//! Recent arrival polling. Polling is the portable fallback.
use crate::App;
use dakia_mail_provider as p;
use dakia_storage::AuthorizedAccount;
use serde::{Deserialize, Serialize};
#[cfg(test)]
pub(crate) mod full_text;
#[cfg(test)]
pub(crate) mod recent_bodies;
pub(crate) mod starred;
#[derive(Default, Serialize, Deserialize)]
pub(crate) struct State {
    pub(crate) folders: Vec<p::Folder>,
    index: usize,
    pub(crate) refreshed: i64,
    // Preserve legacy reconciliation checkpoints across rollback.
    #[serde(flatten)]
    retained: std::collections::BTreeMap<String, serde_json::Value>,
}
// Only successful provider work permits a bounded follow-up executor turn.
#[tracing::instrument(target = "dakia_server::diagnostics", skip_all, fields(account_key = crate::diagnostics::correlation(a.id()), purpose = "metadata"))]
pub(crate) async fn tick(app: &App, a: &AuthorizedAccount) -> crate::Result<bool> {
    let lane = app.mail.sync_lane(a).await;
    let _guard = lane.lock().await;
    let provider = app.mail.provider(&app.store, a).await?;
    if let Some(graph) = provider.graph() {
        return crate::graph_sync::tick(app, a, graph).await;
    }
    let mut state: State = app
        .store
        .provider_document(a, "sync:folders")
        .await?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    if state.folders.is_empty() || chrono::Utc::now().timestamp() - state.refreshed > 300 {
        state.folders = app.mail.folders(&app.store, a).await?;
        state.folders.sort_by_key(|f| {
            if f.name.eq_ignore_ascii_case("INBOX") {
                0
            } else if f
                .attributes
                .iter()
                .any(|s| s.trim_start_matches('\\').eq_ignore_ascii_case("Sent"))
            {
                1
            } else {
                2
            }
        });
        state.refreshed = chrono::Utc::now().timestamp();
    }
    if state.folders.is_empty() {
        return Ok(false);
    }
    save_state(app, a, &state).await?;
    if !provider.supports_head() {
        return Ok(false);
    }
    let inbox = app.mail.poll_head(&app.store, a, "INBOX").await?;
    let settings = app.mail.settings(&app.store, a).await?;
    let sent = p::imap::sent_candidates(&state.folders, settings.sent_folder.as_deref())
        .unwrap_or_default();
    for folder in sent {
        if app.mail.poll_head(&app.store, a, &folder).await? {
            return Ok(true);
        }
    }
    Ok(inbox)
}

async fn save_state(app: &App, a: &AuthorizedAccount, state: &State) -> crate::Result<()> {
    app.store
        .put_provider_document(
            a,
            "sync:folders",
            &serde_json::to_string(state).map_err(dakia_storage::Error::from)?,
        )
        .await?;
    Ok(())
}
