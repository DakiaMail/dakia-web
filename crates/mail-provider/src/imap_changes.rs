//! Positive Gmail changes only. No absence or membership proof is returned.
use super::*;

impl ImapProvider {
    pub async fn gmail_changes(
        &self,
        cp: &ModseqCheckpoint,
        cursor: Option<&ChangeWindow>,
        known: &dyn MetadataLookup,
    ) -> Result<GmailChanges> {
        if self.config.kind != ProviderKind::Gmail
            || cp.account_id != self.config.account_id
            || cp.uidvalidity == 0
            || cp.modseq == 0
        {
            return Err(error(ErrorKind::InvalidInput, "invalid Gmail checkpoint"));
        }
        self.bounded(self.change_window(cp, cursor, known)).await
    }

    async fn change_window(
        &self,
        cp: &ModseqCheckpoint,
        cursor: Option<&ChangeWindow>,
        known: &dyn MetadataLookup,
    ) -> Result<GmailChanges> {
        let folder = quote(&cp.folder)?;
        let mut s = self.command().await?;
        let caps = capabilities(&mut s).await?;
        if !has(&caps, "CONDSTORE") || !has(&caps, "X-GM-EXT-1") {
            s.recycle();
            return Ok(GmailChanges::Audit);
        }
        let selected = checked(&mut s, &format!("EXAMINE {folder} (CONDSTORE)")).await?;
        let Some(high) = selected.highest_modseq.filter(|v| {
            !selected.no_modseq && *v >= cp.modseq && selected.uidvalidity == Some(cp.uidvalidity)
        }) else {
            return Ok(GmailChanges::Audit);
        };
        if high == cp.modseq && cursor.is_none() {
            s.recycle();
            return Ok(GmailChanges::Unchanged);
        }
        let Some(last) = selected.uidnext.and_then(|n| n.checked_sub(1)) else {
            return Ok(GmailChanges::Audit);
        };
        let (through, upper) = match cursor {
            Some(c)
                if c.since == cp.modseq
                    && c.through > cp.modseq
                    && c.through <= high
                    && c.upper > 0
                    && c.upper <= last =>
            {
                (c.through, c.upper)
            }
            Some(_) => return Ok(GmailChanges::Audit),
            None => (high, last),
        };
        // Bound even sparse UID spaces. A very large burst falls back to
        // the paged audit rather than accepting a truncated change set.
        let lower = upper.saturating_sub(65535).max(1);
        let mut rows = Vec::new();
        if upper > 0 {
            let cmd = format!(
                "UID FETCH {lower}:{upper} (UID FLAGS X-GM-MSGID X-GM-LABELS) (CHANGEDSINCE {})",
                cp.modseq
            );
            let changed = checked(&mut s, &cmd).await?.fetches;
            if changed.len() > 200 {
                return Ok(GmailChanges::Audit);
            }
            let mut missing = Vec::new();
            let mut seen = std::collections::HashSet::new();
            for f in changed {
                let (Some(uid), Some(message_id)) = (f.uid, f.gmail_id) else {
                    return Ok(GmailChanges::Audit);
                };
                if !f.has_flags
                    || !f.has_labels
                    || !(lower..=upper).contains(&uid)
                    || !seen.insert(uid)
                {
                    return Ok(GmailChanges::Audit);
                }
                let identity = Identity::Gmail {
                    account_id: cp.account_id.clone(),
                    message_id,
                };
                if f.labels
                    .iter()
                    .any(|l| l.trim_start_matches('\\').eq_ignore_ascii_case("Drafts"))
                    || !known.identity_known(&identity).await?
                {
                    missing.push(uid);
                } else {
                    rows.push(MetadataChange::Mutable(MutableMetadata {
                        reference: MessageRef {
                            account_id: cp.account_id.clone(),
                            folder: cp.folder.clone(),
                            uidvalidity: cp.uidvalidity,
                            uid,
                            graph_id: None,
                        },
                        identity,
                        labels: f.labels,
                        seen: has(&f.flags, "\\Seen"),
                        starred: has(&f.flags, "\\Flagged"),
                    }));
                }
            }
            if !missing.is_empty() {
                let (full, attempted) = self
                    .metadata(&mut s, &cp.folder, cp.uidvalidity, &missing)
                    .await?;
                if attempted != missing.len() || full.len() != missing.len() {
                    return Ok(GmailChanges::Audit);
                }
                rows.extend(full.into_iter().map(MetadataChange::New));
            }
        }
        s.recycle();
        Ok(GmailChanges::Page {
            rows,
            through,
            next: (lower > 1).then_some(ChangeWindow {
                since: cp.modseq,
                through,
                upper: lower - 1,
            }),
        })
    }
}
