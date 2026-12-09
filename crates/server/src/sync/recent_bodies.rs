//! Materialize the reader's rolling 90-day window independently of search.
use super::*;
use chrono::{DateTime, Utc};
use dakia_storage::{RecentBodyCandidate, RecentBodyRetry};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

const STATE: &str = "sync:recent-reader-bodies";
const BATCH_BYTES: u32 = 4 * 1024 * 1024;
const RETRY_AFTER: i64 = 15 * 60;
const RETRY_TTL: i64 = 24 * 60 * 60;

#[derive(Default, Serialize, Deserialize)]
struct Sweep {
    before: Option<(String, String)>,
    due: i64,
    #[serde(default)]
    historical_next: bool,
}

#[tracing::instrument(target = "dakia_server::diagnostics", skip_all, fields(account_key = crate::diagnostics::correlation(a.id()), purpose = "recent_reader_bodies"))]
pub(crate) async fn tick(app: &App, a: &AuthorizedAccount) -> crate::Result<bool> {
    tick_at(app, a, Utc::now()).await
}

pub(crate) async fn tick_at(
    app: &App,
    a: &AuthorizedAccount,
    now: DateTime<Utc>,
) -> crate::Result<bool> {
    let lane = app.mail.sync_lane(a).await;
    let Ok(_guard) = lane.try_lock() else {
        return Ok(false);
    };
    let at = now.timestamp();
    let mut state: Sweep = app
        .store
        .provider_document(a, STATE)
        .await?
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    if state.due > at {
        return Ok(false);
    }
    let cutoff = dakia_storage::recent_body_cutoff(now);
    let cursor = state
        .before
        .as_ref()
        .map(|(date, id)| (date.as_str(), id.as_str()));
    // Alternate arrivals ahead of the historical cursor with historical work.
    let fresh = if cursor.is_some() && !state.historical_next {
        app.store
            .recent_cache_rows(a, &cutoff, cursor, true, at)
            .await?
    } else {
        Vec::new()
    };
    let prioritizing = !fresh.is_empty();
    let rows = if prioritizing {
        fresh
    } else {
        app.store
            .recent_cache_rows(a, &cutoff, cursor, false, at)
            .await?
    };
    if rows.is_empty() {
        // Wrap immediately after history drains: newer mail may still need
        // attention. Throttle only an idle scan of the whole window.
        let wrapped = state.before.take().is_some();
        state.due = if wrapped { 0 } else { at + 30 };
        state.historical_next = false;
        save(app, a, &state, &[], (!wrapped).then_some(at)).await?;
        return Ok(false);
    }

    let mut groups: BTreeMap<(bool, String, u32), Vec<(usize, p::MessageRef)>> = BTreeMap::new();
    for (i, row) in rows.iter().enumerate() {
        // An incomplete batch body is not proof of a stale UID. Put it on the
        // verified single-reader path, where Gmail can use existing alternatives.
        if row.retry.is_some() || row.primary_blocked {
            continue;
        }
        let reference = row
            .reference
            .as_deref()
            .and_then(|raw| serde_json::from_str::<p::MessageRef>(raw).ok());
        if let Some(r) = reference.filter(|r| r.account_id == a.id()) {
            let item_limit = if r.graph_id.is_some() {
                u64::from(BATCH_BYTES)
            } else {
                64 * 1024
            };
            if row.size.is_some_and(|size| size > item_limit) {
                continue;
            }
            let scope = if r.graph_id.is_some() {
                (true, String::new(), 0)
            } else {
                (false, r.folder.clone(), r.uidvalidity)
            };
            groups.entry(scope).or_default().push((i, r));
        }
    }
    let started = Instant::now();
    let mut prefetched: Vec<Option<Vec<u8>>> = vec![None; rows.len()];
    let mut batch_missed = vec![false; rows.len()];
    let mut transport_interrupted = false;
    let mut batches = groups.into_values().filter(|g| g.len() >= 2).peekable();
    if batches.peek().is_some() {
        let provider = app.mail.provider(&app.store, a).await?;
        for group in batches {
            if started.elapsed() >= Duration::from_secs(2) {
                break;
            }
            let refs: Vec<_> = group.iter().map(|(_, r)| r.clone()).collect();
            match provider.fetch_batch_available(&refs, BATCH_BYTES).await {
                Ok(bodies) if bodies.len() == group.len() => {
                    tracing::info!(target: "dakia_server::provider_io", operation = "recent_body_batch",
                        requested = refs.len(), fetched = bodies.iter().flatten().count(), "provider_io");
                    for ((i, _), body) in group.into_iter().zip(bodies) {
                        batch_missed[i] = body.is_none();
                        prefetched[i] = body;
                    }
                }
                Err(error)
                    if matches!(
                        error.kind,
                        p::ErrorKind::Retryable | p::ErrorKind::Authentication
                    ) =>
                {
                    // A transport failure says nothing about individual UIDs.
                    transport_interrupted = true;
                    break;
                }
                _ => {
                    for (i, _) in group {
                        batch_missed[i] = true;
                    }
                }
            }
        }
    }

    let mut stored = false;
    let mut last = None;
    let mut singles = 0;
    let mut can_advance = true;
    let mut retries = Vec::new();
    let mut deferred = 0;
    for ((row, body), missed) in rows.iter().zip(prefetched).zip(batch_missed) {
        let message = &row.message;
        let mut observation = row.observation.clone();
        let result = if let Some(body) = body {
            app.mail
                .cache_prefetched_body(&app.store, a, &message.id, &body)
                .await
        } else if !transport_interrupted
            && singles < 4
            && (singles == 0 || started.elapsed() < Duration::from_secs(2))
        {
            singles += 1;
            // Gmail creates its fence on first access. Capture that fence
            // before fetching; a concurrent later observation must still wake
            // the item rather than get absorbed into this failed attempt.
            if observation.is_none()
                && row.reference.is_some()
                && message.provider_id.starts_with("gmail:")
            {
                observation = Some(app.store.content_references(a, message).await?.token);
            }
            app.mail
                .content_background(&app.store, a, &message.id)
                .await
                .map(|_| ())
        } else {
            if missed {
                // A miss still needs its first individual attempt. Make it
                // immediately eligible without repeating the batch on restart.
                retries.push((message.id.clone(), retry(row, observation, at, false)));
            }
            can_advance = false;
            continue;
        };
        match result {
            Ok(()) => stored = true,
            Err(error)
                if matches!(
                    error.1,
                    "account_reconnect_required"
                        | "provider_unavailable"
                        | "provider_outcome_unknown"
                ) =>
            {
                if missed {
                    retries.push((message.id.clone(), retry(row, observation, at, false)));
                }
                // Retry a provider interruption as a short account pause;
                // it is not evidence that this message is unavailable.
                transport_interrupted = true;
                can_advance = false;
            }
            Err(error) => {
                retries.push((message.id.clone(), retry(row, observation, at, true)));
                deferred += 1;
                tracing::info!(target: "dakia_server::diagnostics", message_key = crate::diagnostics::correlation(&message.id), error = error.1, "reader body unavailable");
            }
        }
        if can_advance {
            last = Some((message.received_at.clone(), message.id.clone()));
        }
    }
    if !prioritizing && last.is_some() {
        state.before = last;
    }
    state.historical_next = prioritizing;
    state.due = if transport_interrupted { at + 30 } else { 0 };
    if !retries.is_empty() {
        tracing::info!(target: "dakia_server::provider_io", operation = "recent_body_retry",
            individual_pending = retries.len() - deferred, deferred, "provider_io");
    }
    // A restart must not advance the historical cursor without its retries.
    save(app, a, &state, &retries, None).await?;
    Ok(stored)
}

fn retry(
    row: &RecentBodyCandidate,
    observation: Option<String>,
    at: i64,
    failed: bool,
) -> RecentBodyRetry {
    let previous = row.retry.as_ref().map_or(0, |retry| retry.failures);
    let delay = if failed {
        RETRY_AFTER * (1 << previous.min(4))
    } else {
        0
    };
    RecentBodyRetry {
        reference: row.reference.clone(),
        observation,
        retry_at: at + delay,
        expires_at: at + RETRY_TTL,
        failures: previous.saturating_add(u32::from(failed)),
    }
}

async fn save(
    app: &App,
    a: &AuthorizedAccount,
    state: &Sweep,
    retries: &[(String, RecentBodyRetry)],
    prune_at: Option<i64>,
) -> crate::Result<()> {
    app.store
        .save_recent_body_progress(
            a,
            STATE,
            &serde_json::to_string(state).map_err(dakia_storage::Error::from)?,
            retries,
            prune_at,
        )
        .await?;
    Ok(())
}
