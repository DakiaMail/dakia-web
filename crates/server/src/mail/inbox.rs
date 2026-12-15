//! Local inbox reads never wait on a provider or its reconciliation lane.
use super::*;
use std::time::Instant;
use tracing::Instrument;

#[derive(Default)]
pub(super) struct HeadRetry {
    failures: u32,
    superseded: bool,
    empty_sent: u8,
    retry_at: Option<Instant>,
}

impl HeadRetry {
    fn failed(&mut self) {
        self.failures = self.failures.saturating_add(1);
        self.retry_at = Some(
            Instant::now()
                + Duration::from_secs((5u64 << self.failures.saturating_sub(1).min(4)).min(60)),
        );
    }
}

impl MailRuntime {
    /// A head owns a separate bounded lane. It has a persisted watermark and poll
    /// budget, independent of the historical continuation and its cooldown.
    pub(crate) async fn check_head(
        &self,
        store: &Store,
        a: &AuthorizedAccount,
        folder: &str,
    ) -> Result<bool> {
        self.check_head_due(store, a, folder, 5).await
    }

    /// A real IDLE notification supersedes the successful poll cooldown, but
    /// still coalesces with in-flight work and respects transport backoff.
    pub(crate) async fn check_head_from_idle(
        &self,
        store: &Store,
        a: &AuthorizedAccount,
        folder: &str,
    ) -> Result<bool> {
        self.check_head_due(store, a, folder, 0).await
    }

    pub(crate) async fn poll_head(
        &self,
        store: &Store,
        a: &AuthorizedAccount,
        folder: &str,
    ) -> Result<bool> {
        let interval = if folder.eq_ignore_ascii_case("INBOX") {
            60
        } else {
            15
        };
        self.check_head_due(store, a, folder, interval).await
    }

    async fn check_head_due(
        &self,
        store: &Store,
        a: &AuthorizedAccount,
        folder: &str,
        interval: i64,
    ) -> Result<bool> {
        let slot = self
            .head_lanes
            .lock()
            .await
            .entry((a.id().into(), folder.eq_ignore_ascii_case("INBOX")))
            .or_default()
            .clone();
        let mut account = if interval == 0 {
            // A real IDLE hint can occur after an in-flight poll observed the
            // provider, so dropping it would defer fresh mail to fallback polling.
            // There is only one listener per account; hold at most one waiter.
            let Ok(account) = tokio::time::timeout(Duration::from_secs(22), slot.lock()).await
            else {
                return Ok(false);
            };
            account
        } else {
            let Ok(account) = slot.try_lock() else {
                return Ok(false);
            };
            account
        };
        let retry = account.entry(folder.into()).or_default();
        if retry.retry_at.is_some_and(|at| at > Instant::now()) {
            return Ok(false);
        }
        // A single hint can race a local write. Retry once under the same
        // arrival reservation without advancing the rejected watermark.
        retry.superseded = false;
        let mut result = self.head_if_due(store, a, folder, interval, retry).await;
        if matches!(result, Ok(false)) && retry.superseded && folder.eq_ignore_ascii_case("INBOX") {
            retry.superseded = false;
            result = self.head_if_due(store, a, folder, 0, retry).await;
        }
        if let Err(error) = &result {
            if error.1 == "account_reconnect_required" {
                store.account_state(a, AccountState::Reconnect).await?;
            } else if folder.eq_ignore_ascii_case("INBOX") {
                store.inbox_arrival_result(a, false).await?;
            }
        }
        result
    }

    async fn head_if_due(
        &self,
        store: &Store,
        a: &AuthorizedAccount,
        folder: &str,
        interval: i64,
        retry: &mut HeadRetry,
    ) -> Result<bool> {
        let provider = self.provider(store, a).await?;
        if let Some(graph) = provider.graph() {
            if folder.eq_ignore_ascii_case("INBOX") {
                let result = crate::graph_sync::arrivals(self, store, a, graph, interval).await;
                match &result {
                    Ok(true) => *retry = HeadRetry::default(),
                    Err(_) => retry.failed(),
                    _ => {}
                }
                return result;
            }
            return Ok(false);
        }
        if !provider.supports_head() {
            return Ok(false);
        }
        let at_key = format!("sync:head-at:{folder}");
        let now = chrono::Utc::now().timestamp();
        let at = store
            .provider_document(a, &at_key)
            .await?
            .and_then(|s| s.parse::<i64>().ok());
        // A filing or explicit Sent refresh writes zero. It must win over
        // quiet polling, but never bypass a provider failure deadline.
        let sent = !folder.eq_ignore_ascii_case("INBOX");
        if sent && at == Some(0) {
            retry.empty_sent = 0;
        }
        let interval = if sent && interval == 15 {
            interval << retry.empty_sent
        } else {
            interval
        };
        if retry.failures == 0 && at.is_some_and(|at| now.saturating_sub(at) < interval) {
            return Ok(false);
        }
        // Failed attempts also consume a polling budget, but never a watermark.
        store
            .put_provider_document(a, &at_key, &now.to_string())
            .await?;
        let after: Option<p::HeadCheckpoint> = store
            .provider_document(a, &format!("sync:head:{folder}"))
            .await?
            .and_then(|s| serde_json::from_str(&s).ok());
        // The durable event cursor is the account's observation generation.
        // Fetch outside the commit lane so a slow page/write cannot consume
        // arrival transport capacity. Recheck after acquiring the commit lane.
        let observed = store.event_cursor(a).await?;
        let epoch_key = format!("thread:epoch:{folder}");
        let starting_epoch = store.provider_document(a, &epoch_key).await?;
        let page = match provider.head(folder, after.as_ref()).await {
            Ok(page) => {
                retry.failures = 0;
                retry.retry_at = None;
                page
            }
            Err(error) => {
                retry.failed();
                return Err(provider_error(error));
            }
        };
        let lane = self.reconciliation_lane(a).await;
        let _guard = lane.lock().await;
        if store.event_cursor(a).await? != observed
            || store.provider_document(a, &epoch_key).await? != starting_epoch
        {
            // Never advance the watermark for discarded observations. Make the
            // same read eligible again after the short coalescing window.
            store.put_provider_document(a, &at_key, "0").await?;
            retry.superseded = true;
            tracing::info!(target: "dakia_server::provider_io",
                operation = "arrival_observation_discarded",
                inbox = folder.eq_ignore_ascii_case("INBOX"),
                account_key = crate::diagnostics::correlation(a.id()), "provider_io");
            return Ok(false);
        }
        if page.checkpoint.account_id != a.id() || page.checkpoint.folder != folder {
            return Err(ApiFailure(StatusCode::FORBIDDEN, "account_mismatch"));
        }
        if page.rows.len() > 50
            || after.as_ref().is_some_and(|old| {
                old.uidvalidity == page.checkpoint.uidvalidity && page.checkpoint.uid < old.uid
            })
            || page
                .rows
                .iter()
                .any(|m| m.reference.uid > page.checkpoint.uid)
        {
            return Err(ApiFailure(
                StatusCode::BAD_GATEWAY,
                "invalid_provider_metadata",
            ));
        }
        let empty = page.rows.is_empty();
        let rows = self
            .ingest_metadata(store, a, folder, page.checkpoint.uidvalidity, page.rows)
            .await?;
        store
            .record_incremental(
                a,
                folder,
                &rows,
                &serde_json::to_string(&page.checkpoint).map_err(Error::from)?,
            )
            .await?;
        if folder.eq_ignore_ascii_case("INBOX") {
            store.inbox_arrival_result(a, true).await?;
        } else {
            retry.empty_sent = if empty {
                (retry.empty_sent + 1).min(3)
            } else {
                0
            };
        }
        Ok(true)
    }

    pub(crate) async fn sync_lane(&self, a: &AuthorizedAccount) -> Arc<Mutex<()>> {
        self.sync_lanes
            .lock()
            .await
            .entry(a.id().into())
            .or_default()
            .clone()
    }

    pub(crate) async fn begin_sync(&self, a: &AuthorizedAccount) -> SyncActivity {
        let counter = self
            .sync_activity
            .lock()
            .await
            .entry(a.id().into())
            .or_default()
            .clone();
        counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        SyncActivity(counter)
    }

    /// Account progress is reserved for explicit refreshes.
    pub(crate) async fn sync_active(&self, a: &AuthorizedAccount) -> bool {
        self.sync_activity
            .lock()
            .await
            .get(a.id())
            .is_some_and(|counter| counter.load(std::sync::atomic::Ordering::Relaxed) > 0)
    }

    /// At most one queued/running refresh per account. One page per turn keeps
    /// ordinary background backfill and mutations moving; cooldown bounds polls.
    pub(crate) async fn refresh_inbox(&self, store: &Store, a: &AuthorizedAccount, explicit: bool) {
        let slot = self
            .inbox_refreshes
            .lock()
            .await
            .entry(a.id().into())
            .or_default()
            .clone();
        let Ok(mut guard) = slot.try_lock_owned() else {
            return;
        };
        let retrying = {
            let lanes = self.head_lanes.lock().await;
            lanes
                .get(&(a.id().into(), true))
                .and_then(|lane| lane.try_lock().ok())
                .is_some_and(|heads| {
                    heads
                        .get("INBOX")
                        .is_some_and(|retry| retry.failures > 0 || retry.superseded)
                })
        };
        // Failed arrival checks retain their own exponential retry deadline;
        // the successful-poll cooldown must not hide a due recovery attempt.
        if guard.is_some_and(|t| {
            t.elapsed() < Duration::from_secs(if explicit || retrying { 5 } else { 60 })
        }) {
            return;
        }
        *guard = Some(Instant::now());
        let (runtime, store, a) = (self.clone(), store.clone(), a.clone());
        let span = tracing::info_span!(target: "dakia_server::diagnostics", "inbox_refresh",
            account_key = crate::diagnostics::correlation(a.id()),
            refresh_key = %uuid::Uuid::new_v4());
        tokio::spawn(async move {
            let _activity = if explicit { Some(runtime.begin_sync(&a).await) } else { None };
            let started = Instant::now();
            tracing::info!(target: "dakia_server::diagnostics", stage = "queued", "inbox refresh started");
            let mut lane_wait_ms = 0;
            let mut stage = "seed_memberships";
            let mut fallback_check = false;
            let result = async {
                store.seed_inbox_memberships(&a).await?;
                stage = "head";
                let checked = if explicit {
                    runtime.check_head(&store, &a, "INBOX").await?
                } else {
                    runtime.poll_head(&store, &a, "INBOX").await?
                };
                if checked {
                    stage = "persist_head";
                    return Ok(());
                }
                let provider = runtime.provider(&store, &a).await?;
                if provider.supports_head() || provider.graph().is_some() {
                    stage = "no_scan_state";
                    return Ok(());
                }
                stage = "scan_state";
                fallback_check = true;
                let lane = runtime.sync_lane(&a).await;
                let _sync = lane.lock().await;
                lane_wait_ms = started.elapsed().as_millis() as u64;
                let (scan, verified) = runtime.prepare_scan(&store, &a, "INBOX").await?;
                if verified {
                    stage = "unchanged_snapshot";
                    store.inbox_scan_result(&a, None).await?;
                    store.inbox_arrival_result(&a, true).await?;
                    return Ok(());
                }
                let Some((generation, continuation)) = scan else {
                    stage = "no_scan_state";
                    return Ok(());
                };
                stage = "scan_page";
                fallback_check = continuation.is_none();
                runtime
                    .record_snapshot_page(&store, &a, "INBOX", generation, continuation.as_deref())
                    .await?;
                store.inbox_scan_result(&a, None).await?;
                if fallback_check {
                    store.inbox_arrival_result(&a, true).await?;
                }
                Ok::<_, ApiFailure>(())
            }
            .await;
            if let Err(error) = result {
                if error.1 == "provider_observation_superseded" {
                    tracing::info!(target: "dakia_server::diagnostics", stage = "superseded", outcome = "skipped", "newer account state retained");
                    *guard = Some(Instant::now());
                    return;
                }
                tracing::warn!(target: "dakia_server::diagnostics", stage, reason = error.1,
                    lane_wait_ms, elapsed_ms = started.elapsed().as_millis() as u64,
                    outcome = "failed", "inbox refresh completed; saved mail retained");
                if error.1 == "provider_reference_changed" {
                    let _ = store.reset_scan(&a, "INBOX").await;
                }
                // Store only the API's allowlisted code, never provider text.
                if matches!(stage, "scan_state" | "scan_page" | "unchanged_snapshot")
                    && (store.inbox_scan_result(&a, Some(error.1)).await.is_err()
                        || (fallback_check && store.inbox_arrival_result(&a, false).await.is_err()))
                {
                    tracing::warn!(target: "dakia_server::diagnostics", stage = "persist_error",
                        "inbox refresh error not persisted");
                }
            } else {
                tracing::info!(target: "dakia_server::diagnostics", stage,
                    lane_wait_ms, elapsed_ms = started.elapsed().as_millis() as u64,
                    outcome = if stage == "no_scan_state" { "skipped" } else { "success" }, "inbox refresh completed");
            }
            *guard = Some(Instant::now());
        }.instrument(span));
    }
}

#[cfg(test)]
mod retry_tests {
    use super::*;

    #[test]
    fn account_read_retry_delays_grow_and_remain_capped() {
        let mut retry = HeadRetry::default();
        for seconds in [5, 10, 20, 40, 60, 60, 60] {
            let before = Instant::now();
            retry.failed();
            let delay = retry.retry_at.unwrap().duration_since(before);
            assert!(delay >= Duration::from_secs(seconds));
            assert!(delay < Duration::from_secs(seconds + 1));
        }
    }
}
