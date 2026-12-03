//! Materialize the reader's rolling 90-day window independently of search.
use super::*;
use chrono::Utc;
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

const STATE: &str = "sync:recent-reader-bodies";
const BATCH_BYTES: u32 = 4 * 1024 * 1024;

#[derive(Default, Serialize, Deserialize)]
struct Sweep {
    before: Option<(String, String)>,
    due: i64,
    #[serde(default)]
    historical_next: bool,
}

#[tracing::instrument(target = "dakia_server::diagnostics", skip_all, fields(account_key = crate::diagnostics::correlation(a.id()), purpose = "recent_reader_bodies"))]
pub(crate) async fn tick(app: &App, a: &AuthorizedAccount) -> crate::Result<bool> {
    let lane = app.mail.sync_lane(a).await;
    let Ok(_guard) = lane.try_lock() else {
        return Ok(false);
    };
    let now = Utc::now();
    let mut state: Sweep = app
        .store
        .provider_document(a, STATE)
        .await?
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    if state.due > now.timestamp() {
        return Ok(false);
    }
    let cutoff = dakia_storage::recent_body_cutoff(now);
    let cursor = state
        .before
        .as_ref()
        .map(|(date, id)| (date.as_str(), id.as_str()));
    // Once the historical cursor has moved, arrivals can land ahead of it.
    // Give them the next bounded batch, while reserving alternate turns for
    // historical mail even when new arrivals never stop.
    let fresh = if cursor.is_some() && !state.historical_next {
        app.store
            .recent_cache_rows(a, &cutoff, cursor, true)
            .await?
    } else {
        Vec::new()
    };
    let prioritizing = !fresh.is_empty();
    let rows = if prioritizing {
        fresh
    } else {
        app.store
            .recent_cache_rows(a, &cutoff, cursor, false)
            .await?
    };
    if rows.is_empty() {
        // Wrap immediately after history drains: newer mail may still need
        // attention. Throttle only an idle scan of the whole window.
        state.due = if state.before.take().is_some() {
            0
        } else {
            now.timestamp() + 30
        };
        state.historical_next = false;
        save(app, a, &state).await?;
        return Ok(false);
    }

    let mut groups: BTreeMap<(bool, String, u32), Vec<(usize, p::MessageRef)>> = BTreeMap::new();
    for (i, row) in rows.iter().enumerate() {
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
                // A known large message uses the individual path without
                // causing all of the folder's small bodies to miss the batch.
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
    let provider = app.mail.provider(&app.store, a).await?;
    let mut prefetched: Vec<Option<Vec<u8>>> = vec![None; rows.len()];
    // Group by IMAP folder/UIDVALIDITY (or Graph account), preserving a
    // one-to-one correspondence with the ordered, verified batch results.
    let mut transport_interrupted = false;
    for group in groups.into_values().filter(|g| g.len() >= 2) {
        if started.elapsed() >= Duration::from_secs(2) {
            break;
        }
        let refs: Vec<_> = group.iter().map(|(_, r)| r.clone()).collect();
        match provider.fetch_batch_available(&refs, BATCH_BYTES).await {
            Ok(bodies) if bodies.len() == group.len() => {
                tracing::info!(target: "dakia_server::provider_io", operation = "recent_body_batch",
                    requested = refs.len(), fetched = bodies.iter().flatten().count(), "provider_io");
                for ((i, _), body) in group.into_iter().zip(bodies) {
                    prefetched[i] = body;
                }
            }
            Err(error)
                if matches!(
                    error.kind,
                    p::ErrorKind::Retryable | p::ErrorKind::Authentication
                ) =>
            {
                // A failed wire turn has no verified partial data. Keep its
                // rows pending, rather than immediately opening more sockets
                // to retry each of them individually.
                transport_interrupted = true;
                break;
            }
            _ => {}
        }
    }
    let mut stored = false;
    let mut last = None;
    let mut singles = 0;
    let mut can_advance = true;
    for (row, body) in rows.iter().zip(prefetched) {
        let message = &row.message;
        let result = if let Some(body) = body {
            app.mail
                .cache_prefetched_body(&app.store, a, &message.id, &body)
                .await
        } else if !transport_interrupted
            && singles < 4
            && (singles == 0 || started.elapsed() < Duration::from_secs(2))
        {
            // Continue past unavailable/oversized mail; retry on the next
            // sweep. Use the normal path for Gmail's alternate references.
            singles += 1;
            app.mail
                .content_background(&app.store, a, &message.id)
                .await
                .map(|_| ())
        } else {
            can_advance = false;
            continue;
        };
        match result {
            Ok(()) => stored = true,
            Err(error) => {
                tracing::info!(target: "dakia_server::diagnostics", message_key = crate::diagnostics::correlation(&message.id), error = error.1, "reader body unavailable")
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
    // Back off after failures rather than keeping provider recovery busy.
    state.due = if transport_interrupted {
        now.timestamp() + 30
    } else if stored {
        0
    } else {
        now.timestamp() + 5
    };
    save(app, a, &state).await?;
    Ok(stored)
}

async fn save(app: &App, a: &AuthorizedAccount, state: &Sweep) -> crate::Result<()> {
    app.store
        .put_provider_document(
            a,
            STATE,
            &serde_json::to_string(state).map_err(dakia_storage::Error::from)?,
        )
        .await?;
    Ok(())
}
