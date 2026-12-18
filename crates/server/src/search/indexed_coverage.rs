//! Coverage describes retrieval; it must never gate independent positives.
use super::*;

pub(super) async fn read(
    app: &App,
    a: &dakia_storage::AuthorizedAccount,
    query: &Search,
    has_attachment: bool,
    discovered: bool,
    folders: Vec<String>,
) -> (AccountCoverage, Vec<SearchDegradation>) {
    // A retained pre-upgrade snapshot cannot certify today's archive.
    // The provider supplement reports its own completion or failure.
    let _ = (app, query, has_attachment, discovered);
    (
        AccountCoverage {
            account_id: a.id().into(),
            folder_ids: folders,
            inbox: None,
            state: CoverageState::Partial,
            error: None,
        },
        vec![],
    )
}
