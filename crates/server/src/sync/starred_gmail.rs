//! Gmail owns the selectable Flagged mailbox. Poll its positive UIDs, not every label.
use super::*;
use crate::{mail::provider_error, ApiFailure};
use axum::http::StatusCode;
use std::{collections::VecDeque, sync::Arc};

const POLL: i64 = 300;
const REPAIR: i64 = 3600;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct State {
    folder: String,
    epoch: u32,
    present: Vec<u32>,
    known: Vec<u32>,
    due: i64,
    fallback_until: i64,
    repair_at: i64,
    verify_after: String,
    verify_due: i64,
    #[serde(default)]
    vanished: VecDeque<u32>,
}

impl State {
    pub(super) fn primary(&self) -> Option<&str> {
        (self.epoch != 0 && self.fallback_until == 0).then_some(self.folder.as_str())
    }
}

fn has_role(folder: &p::Folder, role: &str) -> bool {
    folder.selectable
        && folder
            .attributes
            .iter()
            .any(|a| a.trim_start_matches('\\').eq_ignore_ascii_case(role))
}

fn unique_role<'a>(folders: &'a [p::Folder], role: &str) -> Option<&'a str> {
    let mut matched = folders.iter().filter(|folder| has_role(folder, role));
    let first = matched.next()?;
    matched.next().is_none().then_some(first.name.as_str())
}

pub(super) enum Outcome {
    Fallback,
    Idle,
    Checked(crate::Result<()>),
}

pub(super) async fn tick(
    app: &App,
    a: &AuthorizedAccount,
    folders: &[p::Folder],
    state: &mut State,
    now: i64,
) -> crate::Result<Outcome> {
    let Some(folder) = unique_role(folders, "Flagged") else {
        *state = State::default();
        return Ok(Outcome::Fallback);
    };
    let provider = app.mail.provider(&app.store, a).await?;
    if !provider.supports_gmail_starred() {
        *state = State::default();
        return Ok(Outcome::Fallback);
    }
    if state.folder != folder {
        *state = State {
            folder: folder.into(),
            ..State::default()
        };
    }
    if state.fallback_until > now {
        return Ok(Outcome::Fallback);
    }
    if state.due > now {
        if state.epoch != 0 && state.verify_due <= now {
            if let Err(error) = verify_one(app, a, &provider, folders, state, now).await {
                state.verify_due = now + 60;
                tracing::info!(target: "dakia_server::diagnostics", operation = "starred_verify", outcome = "deferred", reason = error.1, "mail_work");
            }
        }
        return Ok(Outcome::Idle);
    }
    state.due = now + POLL; // pace failures; never fall back in a hot loop.
    let known = if state.repair_at > now {
        state.known.as_slice()
    } else {
        &[]
    };
    let observed = app.store.event_cursor(a).await?;
    let timestamp = chrono::Utc::now().timestamp_micros();
    let _activity = app.mail.begin_sync(a).await;
    let page = match provider
        .gmail_starred_page(folder, state.epoch, known)
        .await
    {
        Ok(Some(page)) => page,
        Ok(None) => {
            *state = State {
                folder: folder.into(),
                fallback_until: now + POLL,
                ..State::default()
            };
            // One provider attempt this turn. The next turn uses portable discovery.
            return Ok(Outcome::Idle);
        }
        Err(error) => return Ok(Outcome::Checked(Err(provider_error(error)))),
    };
    let invalid = || ApiFailure(StatusCode::BAD_GATEWAY, "invalid_provider_metadata");
    if page.uidvalidity == 0 || page.uids.len() > p::GMAIL_STARRED_UID_LIMIT
        || page.uids.first() == Some(&0)
        || page.uids.windows(2).any(|p| p[0] >= p[1])
        || page.rows.len() > 50
        || page.rows.iter().any(|row| !row.starred || page.uids.binary_search(&row.reference.uid).is_err()
            || !matches!(&row.identity, p::Identity::Gmail {account_id, message_id} if account_id == a.id() && *message_id != 0))
    {
        return Ok(Outcome::Checked(Err(invalid())));
    }
    let lane = app.mail.reconciliation_lane(a).await;
    let _commit = lane.lock().await;
    if app.store.event_cursor(a).await? != observed {
        state.due = now + 15;
        return Ok(Outcome::Idle);
    }
    let mut merged: Vec<_> = if state.epoch == page.uidvalidity {
        known
            .iter()
            .copied()
            .filter(|uid| page.uids.binary_search(uid).is_ok())
            .collect()
    } else {
        Vec::new()
    };
    merged.extend(page.rows.iter().map(|row| row.reference.uid));
    merged.sort_unstable();
    merged.dedup();
    let progressed = !page.rows.is_empty();
    if progressed {
        if let Err(error) = app
            .mail
            .ingest_metadata_at(
                &app.store,
                a,
                folder,
                page.uidvalidity,
                page.rows,
                timestamp,
            )
            .await
        {
            return Ok(Outcome::Checked(Err(error)));
        }
    }
    if state.epoch != page.uidvalidity {
        state.verify_after.clear();
        state.verify_due = 0;
        state.vanished.clear();
    } else {
        // Queue known positives that disappeared, ahead of the generic local
        // walk. A reappearing UID cancels the queued verification, not a flag.
        state
            .vanished
            .retain(|uid| page.uids.binary_search(uid).is_err());
        let room = p::GMAIL_STARRED_UID_LIMIT.saturating_sub(state.vanished.len());
        let missing: Vec<_> = state
            .known
            .iter()
            .copied()
            .filter(|uid| page.uids.binary_search(uid).is_err() && !state.vanished.contains(uid))
            .take(room)
            .collect();
        if !missing.is_empty() {
            state.verify_due = 0;
            state.vanished.extend(missing);
        }
    }
    if state.repair_at <= now {
        state.repair_at = now + REPAIR;
    }
    state.epoch = page.uidvalidity;
    state.present = page.uids;
    state.known = merged;
    state.fallback_until = 0;
    if state.known.len() < state.present.len() && progressed {
        state.due = now; // Bounded next executor turn, not an inline page loop.
    }
    Ok(Outcome::Checked(Ok(())))
}

#[tracing::instrument(target = "dakia_server::diagnostics", skip_all, fields(account_key = crate::diagnostics::correlation(a.id()), purpose = "starred_verify"))]
async fn verify_one(
    app: &App,
    a: &AuthorizedAccount,
    provider: &Arc<dyn p::MailProvider>,
    folders: &[p::Folder],
    state: &mut State,
    now: i64,
) -> crate::Result<()> {
    // Do not infer removals when the positive scan itself is behind or partial.
    if state.present.len() != state.known.len() {
        return Ok(());
    }
    if let Some(uid) = state.vanished.pop_front() {
        let reference = p::MessageRef {
            graph_id: None,
            account_id: a.id().into(),
            folder: state.folder.clone(),
            uidvalidity: state.epoch,
            uid,
        };
        if let Some(message) = app
            .mail
            .known_message_at_reference(&app.store, a, &reference)
            .await?
        {
            if message.starred {
                let observed = app.store.event_cursor(a).await?;
                if let Err(error) =
                    verify_message(app, a, provider, folders, state, &message, observed).await
                {
                    state.vanished.push_back(uid);
                    return Err(error);
                }
            }
        }
        return Ok(());
    }
    let rows = app.store.starred_cache_rows(a, &state.verify_after).await?;
    if rows.is_empty() {
        state.verify_after.clear();
        state.verify_due = now + POLL;
        return Ok(());
    }
    for message in rows {
        state.verify_after = message.id.clone();
        let observed = app.store.event_cursor(a).await?;
        let reference: Option<p::MessageRef> = app
            .store
            .provider_document(
                a,
                &format!("member-reference:{}:{}", message.id, state.folder),
            )
            .await?
            .and_then(|raw| serde_json::from_str(&raw).ok());
        if reference.as_ref().is_some_and(|r| {
            r.account_id == a.id()
                && r.folder == state.folder
                && r.uidvalidity == state.epoch
                && state.present.binary_search(&r.uid).is_ok()
        }) {
            continue;
        }
        if verify_message(app, a, provider, folders, state, &message, observed).await? {
            break;
        }
    }
    Ok(())
}

async fn verify_message(
    app: &App,
    a: &AuthorizedAccount,
    provider: &Arc<dyn p::MailProvider>,
    folders: &[p::Folder],
    state: &State,
    message: &dakia_domain::Message,
    observed: u32,
) -> crate::Result<bool> {
    let Some(id) = message
        .provider_id
        .strip_prefix("gmail:")
        .and_then(|id| id.parse().ok())
    else {
        return Ok(false);
    };
    let mut candidates = Vec::new();
    if let Some(all) = unique_role(folders, "All").filter(|all| *all != state.folder) {
        candidates.push(all.to_owned());
    }
    for raw in app
        .store
        .message_reference_documents(a, &message.id)
        .await?
    {
        let Ok(reference) = serde_json::from_str::<p::MessageRef>(&raw) else {
            continue;
        };
        if reference.account_id == a.id()
            && reference.folder != state.folder
            && folders
                .iter()
                .any(|folder| folder.selectable && folder.name == reference.folder)
            && !candidates.contains(&reference.folder)
        {
            candidates.push(reference.folder);
            if candidates.len() >= 2 {
                break;
            }
        }
    }
    if candidates.is_empty() {
        return Ok(false);
    }
    let timestamp = chrono::Utc::now().timestamp_micros();
    let _activity = app.mail.begin_sync(a).await;
    let result = provider
        .resolve_gmail_message(id, &candidates)
        .await
        .map_err(provider_error)?;
    if let Some(row) = result {
        if row.reference.account_id != a.id()
            || !candidates.contains(&row.reference.folder)
            || !matches!(&row.identity, p::Identity::Gmail {account_id, message_id} if account_id == a.id() && *message_id == id)
        {
            return Err(ApiFailure(
                StatusCode::BAD_GATEWAY,
                "invalid_provider_metadata",
            ));
        }
        if !row.starred {
            let lane = app.mail.reconciliation_lane(a).await;
            let _commit = lane.lock().await;
            if app.store.event_cursor(a).await? == observed {
                let folder = row.reference.folder.clone();
                let epoch = row.reference.uidvalidity;
                app.mail
                    .ingest_metadata_at(&app.store, a, &folder, epoch, vec![row], timestamp)
                    .await?;
            }
        }
    }
    Ok(true)
}
