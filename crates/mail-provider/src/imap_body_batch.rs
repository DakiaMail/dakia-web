//! Bounded read-only acquisition for small IMAP messages, including Gmail.
use super::*;
use std::collections::{HashMap, HashSet};

impl ImapProvider {
    pub async fn fetch_batch(
        &self,
        references: &[MessageRef],
        max_bytes: u32,
    ) -> Result<Vec<Vec<u8>>> {
        self.fetch_batch_available(references, max_bytes)
            .await?
            .into_iter()
            .collect::<Option<_>>()
            .ok_or_else(|| {
                error(
                    ErrorKind::Unsupported,
                    "individual body verification required",
                )
            })
    }

    pub(crate) async fn fetch_batch_available(
        &self,
        references: &[MessageRef],
        max_bytes: u32,
    ) -> Result<Vec<Option<Vec<u8>>>> {
        if references.is_empty()
            || references.len() > 50
            || max_bytes == 0
            || max_bytes > 4 * 1024 * 1024
        {
            return Err(error(ErrorKind::InvalidInput, "invalid body batch"));
        }
        let first = &references[0];
        let mut uids = Vec::new();
        for r in references {
            self.check_account(r)?;
            if r.folder != first.folder
                || r.uidvalidity != first.uidvalidity
                || uids.contains(&r.uid)
            {
                return Err(error(ErrorKind::InvalidInput, "body batch scope mismatch"));
            }
            uids.push(r.uid);
        }
        self.bounded(async {
            let mut s = self.read_command().await?;
            if select(&mut s, &first.folder, true).await? != first.uidvalidity {
                return Err(error(ErrorKind::StaleReference, "UIDVALIDITY changed"));
            }
            let sequence = uids
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(",");
            let mut sizes = HashMap::new();
            let mut invalid = HashSet::new();
            for f in fetches(&mut s, &sequence, "UID RFC822.SIZE").await? {
                let Some(uid) = f.uid.filter(|u| uids.contains(u)) else {
                    continue;
                };
                match f.size {
                    Some(size) if size <= max_bytes.min(65536) => {
                        if sizes.insert(uid, size).is_some_and(|old| old != size) {
                            invalid.insert(uid);
                        }
                    }
                    _ => {
                        invalid.insert(uid);
                    }
                }
            }
            // One oversized, missing or conflicting UID must not make all
            // of its siblings repeat a SELECT and FETCH individually.
            let mut bytes_remaining = max_bytes;
            let requested: Vec<_> = uids
                .iter()
                .filter_map(|uid| {
                    let size = sizes.get(uid).copied()?;
                    if invalid.contains(uid) || size > bytes_remaining {
                        return None;
                    }
                    bytes_remaining -= size;
                    Some(*uid)
                })
                .collect();
            let mut bodies = HashMap::new();
            if !requested.is_empty() {
                let mut retained = 0u32;
                let requested_sequence = requested
                    .iter()
                    .map(u32::to_string)
                    .collect::<Vec<_>>()
                    .join(",");
                for f in fetches(&mut s, &requested_sequence, "UID BODY.PEEK[]<0.65537>").await? {
                    let Some(uid) = f.uid.filter(|u| requested.contains(u)) else {
                        continue;
                    };
                    if invalid.contains(&uid) {
                        continue;
                    }
                    let body = f.body.filter(|body| {
                        f.full_body
                            && f.body_offset.unwrap_or(0) == 0
                            && body.len() <= 65536
                            && sizes
                                .get(&uid)
                                .is_some_and(|size| body.len() == *size as usize)
                    });
                    match body {
                        Some(body) if bodies.get(&uid).is_some_and(|old| old == &body) => {}
                        Some(body)
                            if !bodies.contains_key(&uid)
                                && retained + body.len() as u32 <= max_bytes =>
                        {
                            retained += body.len() as u32;
                            bodies.insert(uid, body);
                        }
                        _ => {
                            // Gmail's reported size may disagree with the
                            // body. The individual path can verify its EOF.
                            invalid.insert(uid);
                            if let Some(old) = bodies.remove(&uid) {
                                retained -= old.len() as u32;
                            }
                        }
                    }
                }
            }
            let rows = uids.iter().map(|uid| bodies.remove(uid)).collect();
            s.recycle();
            Ok(rows)
        })
        .await
    }
}
