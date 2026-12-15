//! Gmail's partial folders have a maintenance schedule, never a proof of absence.
use super::*;
use crate::mail::GmailMaintenance;
use dakia_storage::TerminalScan;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Schedule {
    generation: i64,
    due: i64,
    quiet: u8,
    cursor: Option<p::ChangeWindow>,
}

pub(super) enum Turn {
    Waiting,
    Checked,
    Audit,
}

pub(super) async fn check(
    app: &App,
    a: &AuthorizedAccount,
    scan: &TerminalScan,
    folder: &p::Folder,
    schedule: &mut Schedule,
) -> crate::Result<Turn> {
    let now = chrono::Utc::now().timestamp();
    if schedule.generation != scan.generation {
        *schedule = Schedule {
            generation: scan.generation,
            ..Default::default()
        };
    }
    let age = now.saturating_sub(scan.last_scanned_at.unwrap_or(0));
    if age < 300 {
        return Ok(Turn::Waiting);
    }
    if age >= 6 * 3600 {
        return Ok(Turn::Audit);
    }
    if schedule.due > now {
        return Ok(Turn::Waiting);
    }
    let checkpoint = app
        .store
        .provider_document(a, &format!("sync:modseq:{}", folder.name))
        .await?
        .and_then(|s| serde_json::from_str::<p::ModseqCheckpoint>(&s).ok());
    let Some(cp) = checkpoint.filter(|c| {
        c.account_id == a.id()
            && c.folder == folder.name
            && c.modseq > 0
            && c.uidvalidity > 0
            && scan.uidvalidity == Some(i64::from(c.uidvalidity))
    }) else {
        return Ok(Turn::Audit);
    };

    let broad = folder.attributes.iter().any(|v| {
        let role = v.trim_start_matches('\\');
        role.eq_ignore_ascii_case("All") || role.eq_ignore_ascii_case("Important")
    });
    let started = std::time::Instant::now();
    let outcome = app
        .mail
        .gmail_changes(&app.store, a, scan, &cp, schedule.cursor.as_ref())
        .await;
    let (status, rows) = match outcome {
        Err(error) => {
            if error.1 != "provider_observation_superseded" {
                schedule.due = now + 60;
            }
            return Err(error);
        }
        Ok(GmailMaintenance::Audit) => return Ok(Turn::Audit),
        Ok(GmailMaintenance::Unchanged) => {
            schedule.quiet = schedule.quiet.saturating_add(1).min(3);
            schedule.due = now + (300 << schedule.quiet).min(if broad { 1800 } else { 900 });
            ("unchanged", 0)
        }
        Ok(GmailMaintenance::Applied { next, count }) => {
            schedule.quiet = 0;
            schedule.cursor = next;
            schedule.due = if schedule.cursor.is_some() {
                0
            } else {
                now + if broad { 600 } else { 300 }
            };
            ("delta", count)
        }
    };
    tracing::info!(target:"dakia_server::provider_io",operation="gmail_maintenance",outcome=status, rows,
        elapsed_ms=started.elapsed().as_millis() as u64, has_next=schedule.cursor.is_some(),
        account_key=crate::diagnostics::correlation(a.id()),folder_key=crate::diagnostics::correlation(&folder.name),"provider_io");
    Ok(Turn::Checked)
}
