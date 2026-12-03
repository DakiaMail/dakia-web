//! Readback is separate from a write, on a clean connection after uncertainty.
//! Absence alone never proves a move: Gmail recovery requires stable identity
//! in the intended destination as well as loss of the source membership.
use super::*;
impl ImapProvider {
    pub async fn verify_mutation(
        &self,
        r: &MessageRef,
        identity: &Identity,
        change: &Mutation,
    ) -> Result<Option<MutationResult>> {
        self.check_account(r)?;
        match identity {
            Identity::Imap(reference) if reference != r => {
                return Err(error(
                    ErrorKind::InvalidInput,
                    "mutation verification scope mismatch",
                ))
            }
            Identity::Gmail { account_id, .. } if account_id != &self.config.account_id => {
                return Err(error(
                    ErrorKind::InvalidInput,
                    "mutation verification scope mismatch",
                ))
            }
            _ => {}
        }
        // No generic move/copy recovery without stable cross-folder identity.
        let gmail_archive = matches!(
            (identity, change),
            (Identity::Gmail { .. }, Mutation::Archive)
        ) && self.config.kind == ProviderKind::Gmail;
        if !gmail_archive && !matches!(change, Mutation::Seen(_) | Mutation::Starred(_)) {
            return Ok(None);
        }
        self.bounded(async {
            let mut s = self.read_command().await?;
            let selected = checked(&mut s, &format!("EXAMINE {}", quote(&r.folder)?)).await?;
            if selected.uidvalidity != Some(r.uidvalidity) {
                return Err(error(
                    ErrorKind::StaleReference,
                    "UIDVALIDITY changed during mutation verification",
                ));
            }
            if let Mutation::Seen(value) | Mutation::Starred(value) = change {
                let rows = fetches(&mut s, &r.uid.to_string(), "UID FLAGS").await?;
                let flag = if matches!(change, Mutation::Seen(_)) {
                    "\\Seen"
                } else {
                    "\\Flagged"
                };
                let verified = rows.len() == 1
                    && rows[0].uid == Some(r.uid)
                    && rows[0].has_flags
                    && has(&rows[0].flags, flag) == *value;
                s.recycle();
                return Ok(verified.then_some(MutationResult {
                    destination: None,
                    destination_reference: None,
                    requires_rescan: false,
                }));
            }
            // Require Gmail's advertised All Mail role, independently of a
            // user-mapped archive label or the last observed folder reference.
            let dest = self.special_folder(&mut s, "All").await?;
            if dest.eq_ignore_ascii_case("INBOX") {
                return Err(error(
                    ErrorKind::InvalidInput,
                    "archive destination is Inbox",
                ));
            }
            let Identity::Gmail { message_id, .. } = identity else {
                unreachable!()
            };
            if *message_id == 0 {
                return Err(error(ErrorKind::InvalidInput, "invalid Gmail identity"));
            }
            if !r.folder.eq_ignore_ascii_case("INBOX") {
                let rows = fetches(&mut s, &r.uid.to_string(), "UID X-GM-MSGID").await?;
                if rows.len() != 1
                    || rows[0].uid != Some(r.uid)
                    || rows[0].gmail_id != Some(*message_id)
                {
                    return Err(error(
                        ErrorKind::StaleReference,
                        "Gmail reference identity changed",
                    ));
                }
            }
            // The stored reference can be any observed label, including All Mail.
            // Check that epoch above, but prove source membership by stable identity,
            // never by the absence of a folder-local UID.
            let inbox = checked(&mut s, "EXAMINE \"INBOX\"").await?;
            if inbox.uidvalidity.is_none()
                || (r.folder.eq_ignore_ascii_case("INBOX")
                    && inbox.uidvalidity != Some(r.uidvalidity))
            {
                return Err(error(
                    ErrorKind::StaleReference,
                    "Inbox UIDVALIDITY unavailable or changed",
                ));
            }
            if !search_uids(&mut s, &format!("X-GM-MSGID {message_id}"))
                .await?
                .is_empty()
            {
                s.recycle();
                return Ok(None);
            }
            let selected = checked(&mut s, &format!("EXAMINE {}", quote(&dest)?)).await?;
            let validity = selected
                .uidvalidity
                .ok_or_else(|| error(ErrorKind::Unsupported, "missing UIDVALIDITY"))?;
            if dest.eq_ignore_ascii_case(&r.folder) && validity != r.uidvalidity {
                return Err(error(
                    ErrorKind::StaleReference,
                    "archive UIDVALIDITY changed",
                ));
            }
            let uids = search_uids(&mut s, &format!("X-GM-MSGID {message_id}")).await?;
            if uids.len() != 1 || uids[0] == 0 {
                s.recycle();
                return Ok(None);
            }
            // SEARCH is a candidate lookup; FETCH must confirm the exact ID.
            let rows = fetches(&mut s, &uids[0].to_string(), "UID X-GM-MSGID").await?;
            if rows.len() != 1
                || rows[0].uid != Some(uids[0])
                || rows[0].gmail_id != Some(*message_id)
            {
                s.recycle();
                return Ok(None);
            }
            let destination_reference = MessageRef {
                graph_id: None,
                account_id: r.account_id.clone(),
                folder: dest.clone(),
                uidvalidity: validity,
                uid: uids[0],
            };
            s.recycle();
            Ok(Some(MutationResult {
                destination: Some(dest),
                destination_reference: Some(destination_reference),
                requires_rescan: true,
            }))
        })
        .await
    }
}
