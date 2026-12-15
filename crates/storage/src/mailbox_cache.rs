use super::*;
impl MailboxTransaction<'_> {
    async fn learn_recipients(
        &mut self,
        source: &str,
        addresses: &[Address],
        at: &str,
    ) -> Result<()> {
        if source.is_empty() || addresses.len() > 1000 {
            return Err(Error::Invalid);
        }
        let at = DateTime::parse_from_rfc3339(at)
            .map_err(|_| Error::Invalid)?
            .with_timezone(&Utc)
            .to_rfc3339_opts(SecondsFormat::Millis, true);
        for address in addresses {
            if address.email.len() > 320
                || !address.email.contains('@')
                || address.email.chars().any(char::is_control)
            {
                continue;
            }
            let email = address.email.trim();
            let raw = serde_json::to_string(address)?;
            write!(self,"INSERT INTO recipient_evidence(source_id,email,document,observed_at) VALUES(?,?,?,?) ON CONFLICT(source_id,email) DO UPDATE SET document=excluded.document,observed_at=excluded.observed_at",[source,email,&raw,&at],"INSERT INTO recipient_evidence(account_id,source_id,email,document,observed_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(account_id,source_id,email_key) DO UPDATE SET document=excluded.document,observed_at=excluded.observed_at",[&self.account,source,email,&raw,&at]);
        }
        if let Some(id) = source.strip_prefix("sent:") {
            self.refresh_replies(id).await?;
        }
        Ok(())
    }
    async fn message_ids(&mut self, providers: &[String]) -> Result<Vec<String>> {
        let mut ids = Vec::with_capacity(providers.len());
        for provider in providers {
            let candidate = Uuid::new_v4().to_string();
            write!(self,"INSERT INTO message_identities(provider_id,message_id) VALUES(?,?) ON CONFLICT DO NOTHING",[provider,&candidate],"INSERT INTO message_identities(account_id,provider_id,message_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[&self.account,provider,&candidate]);
            ids.push(value!(
                self,
                "SELECT message_id FROM message_identities WHERE provider_id=?",
                [provider],
                "SELECT message_id FROM message_identities WHERE account_id=$1 AND provider_id=$2",
                [&self.account, provider],
                fetch_one
            ));
        }
        Ok(ids)
    }
    async fn put_cache(
        &mut self,
        message: &str,
        blob: &str,
        size: u64,
        budget: u64,
        retain_since: Option<&str>,
    ) -> Result<Vec<String>> {
        if retain_since.is_none() && size > budget {
            return Err(Error::Invalid);
        }
        let size = i64::try_from(size).map_err(|_| Error::Invalid)?;
        let at = now();
        write!(self,"UPDATE received_cache SET last_access=last_access WHERE message_id=?",[message],"UPDATE received_cache SET last_access=last_access WHERE account_id=$1 AND message_id=$2",[&self.account,message]);
        let mut evicted: Vec<String> = value!(
            self,
            "SELECT blob_id FROM received_cache WHERE message_id=?",
            [message],
            "SELECT blob_id FROM received_cache WHERE account_id=$1 AND message_id=$2",
            [&self.account, message],
            fetch_all
        );
        write!(self,"INSERT INTO received_cache(message_id,blob_id,size_bytes,last_access) VALUES(?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET blob_id=excluded.blob_id,size_bytes=excluded.size_bytes,last_access=excluded.last_access",[message,blob,size,&at],"INSERT INTO received_cache(account_id,message_id,blob_id,size_bytes,last_access) VALUES($1,$2,$3,$4,$5) ON CONFLICT(account_id,message_id) DO UPDATE SET blob_id=excluded.blob_id,size_bytes=excluded.size_bytes,last_access=excluded.last_access",[&self.account,message,blob,size,&at]);
        // Recent bodies are a rolling offline window, not part of the
        // best-effort budget for older mail. A locked account transaction
        // serializes cache publication and eviction across readers and sync.
        let cutoff = retain_since.unwrap_or("9999");
        let mut total: i64 = value!(
            self,
            "SELECT COALESCE(SUM(c.size_bytes),0) FROM received_cache c JOIN messages m ON m.id=c.message_id WHERE json_extract(m.document,'$.received_at')<?",
            [cutoff],
            "SELECT COALESCE(SUM(c.size_bytes),0)::BIGINT FROM received_cache c JOIN messages m ON m.account_id=c.account_id AND m.id=c.message_id WHERE c.account_id=$1 AND m.received_at<$2",
            [&self.account, cutoff],
            fetch_one
        );
        if total as u64 <= budget {
            return Ok(evicted);
        }
        let rows:Vec<(String,String,i64)>=tuples!(self,"SELECT c.message_id,c.blob_id,c.size_bytes FROM received_cache c JOIN messages m ON m.id=c.message_id WHERE json_extract(m.document,'$.received_at')<? ORDER BY json_extract(m.document,'$.starred'),c.last_access,c.message_id",[cutoff],"SELECT c.message_id,c.blob_id,c.size_bytes FROM received_cache c JOIN messages m ON m.account_id=c.account_id AND m.id=c.message_id WHERE c.account_id=$1 AND m.received_at<$2 ORDER BY m.starred,c.last_access,c.message_id COLLATE \"C\"",[&self.account,cutoff],fetch_all);
        for (message, blob, size) in rows {
            if total as u64 <= budget {
                break;
            }
            total -= size;
            evicted.push(blob);
            write!(
                self,
                "DELETE FROM received_cache WHERE message_id=?",
                [&message],
                "DELETE FROM received_cache WHERE account_id=$1 AND message_id=$2",
                [&self.account, &message]
            );
        }
        Ok(evicted)
    }
}
impl AccountRepository {
    pub(crate) async fn learn_recipients(
        &self,
        source: &str,
        addresses: &[Address],
        at: &str,
    ) -> Result<()> {
        scoped!(self, scope, true, {
            scope.learn_recipients(source, addresses, at).await
        })
    }
    pub(crate) async fn recipient_suggestions(&self, needle: &str) -> Result<Vec<Address>> {
        // Preserve SQLite's ASCII case folding, including NOCASE identities.
        // Pick the newest matching evidence explicitly instead of relying on a
        // backend-specific choice of a bare document in a grouped query.
        let needle = needle.to_ascii_lowercase();
        transaction!(self, tx, local, false, {
            let rows:Vec<String>=scalar!(local,tx,"WITH matches AS (SELECT document,lower(email) AS email_key,observed_at,ROW_NUMBER() OVER (PARTITION BY email ORDER BY observed_at DESC,source_id) AS chosen,COUNT(*) OVER (PARTITION BY email) AS score FROM recipient_evidence WHERE instr(lower(email),?)>0 OR instr(lower(COALESCE(json_extract(document,'$.name'),'')),?)>0) SELECT document FROM matches WHERE chosen=1 ORDER BY score DESC,observed_at DESC,email_key LIMIT 20",[&needle,&needle],"WITH matches AS (SELECT document,email_key,observed_at,ROW_NUMBER() OVER (PARTITION BY email_key ORDER BY observed_at DESC,source_id COLLATE \"C\") AS chosen,COUNT(*) OVER (PARTITION BY email_key) AS score FROM recipient_evidence WHERE account_id=$1 AND (position($2 IN email_key)>0 OR position($2 IN translate(COALESCE(document::jsonb->>'name',''),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'))>0)) SELECT document FROM matches WHERE chosen=1 ORDER BY score DESC,observed_at DESC,email_key COLLATE \"C\" LIMIT 20",[&self.account,&needle],fetch_all);
            rows.into_iter()
                .map(|raw| Ok(serde_json::from_str(&raw)?))
                .collect()
        })
    }
    pub(crate) async fn sender_subjects(&self, message: &Message) -> Result<Vec<String>> {
        let sender = crate::sender_key::normalize(&message.sender.email);
        transaction!(self, tx, local, false, {
            // A mailbox copy can have a different local ID. Compare the entire
            // sorted RFC ID set (including the message's own ID), never just
            // a common parent. Fall back to the delivery time without headers.
            Ok(scalar!(local,tx,
                "WITH recent AS (
                    SELECT id,json_extract(document,'$.subject') AS subject,json_extract(document,'$.received_at') AS stamp
                    FROM messages WHERE sender_key=? AND id<>? ORDER BY json_extract(document,'$.received_at') DESC LIMIT 20
                )
                SELECT max(r.subject) FROM recent r
                LEFT JOIN provider_documents h ON h.key='thread-headers:'||r.id
                LEFT JOIN provider_documents own ON own.key='thread-headers:'||?
                WHERE r.stamp<>? AND (nullif(json_extract(h.document,'$.ids'),'[]') IS NULL
                    OR json_extract(h.document,'$.ids') IS NOT json_extract(own.document,'$.ids'))
                GROUP BY coalesce(nullif(json_extract(h.document,'$.ids'),'[]'),r.stamp)",
                [&sender,&message.id,&message.id,&message.received_at],
                "WITH recent AS (
                    SELECT id,document::jsonb->>'subject' AS subject,received_at AS stamp
                    FROM messages WHERE account_id=$1 AND sender_key=$2 AND id<>$3 ORDER BY received_at DESC LIMIT 20
                )
                SELECT max(r.subject) FROM recent r
                LEFT JOIN provider_documents h ON h.account_id=$1 AND h.key='thread-headers:'||r.id
                LEFT JOIN provider_documents own ON own.account_id=$1 AND own.key='thread-headers:'||$3
                WHERE r.stamp<>$4 AND (nullif(h.document::jsonb->>'ids','[]') IS NULL
                    OR h.document::jsonb->>'ids' IS DISTINCT FROM own.document::jsonb->>'ids')
                GROUP BY coalesce(nullif(h.document::jsonb->>'ids','[]'),r.stamp)",
                [&self.account,&sender,&message.id,&message.received_at],fetch_all))
        })
    }
    pub(crate) async fn known_recipient(&self, email: &str) -> Result<bool> {
        let email = email.trim().to_ascii_lowercase();
        transaction!(self, tx, local, false, {
            Ok(scalar!(local,tx,"SELECT EXISTS(SELECT 1 FROM recipient_evidence WHERE email=?)",[&email],"SELECT EXISTS(SELECT 1 FROM recipient_evidence WHERE account_id=$1 AND email_key=$2)",[&self.account,&email],fetch_one))
        })
    }
    pub(crate) async fn message_ids(&self, providers: &[String]) -> Result<Vec<String>> {
        scoped!(self, scope, true, { scope.message_ids(providers).await })
    }
    pub(crate) async fn known_provider_message(&self, provider: &str) -> Result<Option<Message>> {
        transaction!(self, tx, local, false, {
            let raw:Option<String>=scalar!(local,tx,"SELECT m.document FROM message_identities i JOIN messages m ON m.id=i.message_id WHERE i.provider_id=?",[provider],"SELECT m.document FROM message_identities i JOIN messages m ON m.account_id=i.account_id AND m.id=i.message_id WHERE i.account_id=$1 AND i.provider_id=$2",[&self.account,provider],fetch_optional);
            raw.map(|raw| Ok(serde_json::from_str(&raw)?)).transpose()
        })
    }
    pub(crate) async fn starred_rows(
        &self,
        before: Option<(&str, &str)>,
        category: Option<&str>,
        filter: &ClassificationFilter,
    ) -> Result<Vec<Message>> {
        let filter = serde_json::to_string(filter)?;
        let date = before.map(|b| b.0);
        let id = before.map(|b| b.1);
        transaction!(self, tx, local, false, {
            let rows:Vec<String>=scalar!(local,tx,&format!("SELECT document FROM messages m CROSS JOIN (SELECT ? AS filter) cf WHERE json_extract(document,'$.starred')=1 AND json_array_length(document,'$.folder_ids')>0 AND CASE WHEN json_valid(json_extract(document,'$.provider_id')) THEN NOT EXISTS(SELECT 1 FROM provider_documents v WHERE v.key='thread:epoch:'||json_extract(json_extract(m.document,'$.provider_id'),'$.folder') AND CAST(v.document AS INTEGER)<>json_extract(json_extract(m.document,'$.provider_id'),'$.uidvalidity')) ELSE 1 END AND (? IS NULL OR json_extract(document,'$.category') IS NULL OR json_extract(document,'$.category')=?) AND (? IS NULL OR (json_extract(document,'$.received_at'),id)<(?,?)) {classification} ORDER BY json_extract(document,'$.received_at') DESC,id DESC LIMIT 51",classification=crate::classification::CLASSIFICATION_SQL),[&filter,category,category,date,date,id],&format!("SELECT m.document FROM messages m CROSS JOIN (SELECT $5::TEXT AS filter) cf WHERE account_id=$1 AND starred AND cardinality(folder_ids)>0 AND NOT EXISTS(SELECT 1 FROM provider_documents v WHERE v.account_id=$1 AND v.key='thread:epoch:'||m.provider_folder AND v.document::BIGINT<>m.provider_epoch) AND ($2::TEXT IS NULL OR category IS NULL OR category=$2) AND ($3::TEXT IS NULL OR (received_at,id)<($3,$4)) {classification} ORDER BY received_at DESC,id DESC LIMIT 51",classification=crate::classification::CLASSIFICATION_PG_SQL),[&self.account,category,date,id,&filter],fetch_all);
            rows.into_iter()
                .map(|raw| Ok(serde_json::from_str(&raw)?))
                .collect()
        })
    }
    pub(crate) async fn starred_cache_rows(&self, after: &str) -> Result<Vec<Message>> {
        transaction!(self, tx, local, false, {
            let rows:Vec<String>=scalar!(local,tx,"SELECT document FROM messages m WHERE id>? AND json_extract(document,'$.starred')=1 AND json_array_length(document,'$.folder_ids')>0 AND CASE WHEN json_valid(json_extract(document,'$.provider_id')) THEN NOT EXISTS(SELECT 1 FROM provider_documents v WHERE v.key='thread:epoch:'||json_extract(json_extract(m.document,'$.provider_id'),'$.folder') AND CAST(v.document AS INTEGER)<>json_extract(json_extract(m.document,'$.provider_id'),'$.uidvalidity')) ELSE 1 END ORDER BY id LIMIT 2",[after],"SELECT m.document FROM messages m WHERE account_id=$1 AND id>$2 AND starred AND cardinality(folder_ids)>0 AND NOT EXISTS(SELECT 1 FROM provider_documents v WHERE v.account_id=$1 AND v.key='thread:epoch:'||m.provider_folder AND v.document::BIGINT<>m.provider_epoch) ORDER BY id LIMIT 2",[&self.account,after],fetch_all);
            rows.into_iter()
                .map(|raw| Ok(serde_json::from_str(&raw)?))
                .collect()
        })
    }
    pub(crate) async fn recent_cache_rows(
        &self,
        cutoff: &str,
        cursor: Option<(&str, &str)>,
        newer: bool,
        now: i64,
    ) -> Result<Vec<RecentBodyCandidate>> {
        let (date, id) = cursor.unwrap_or(("9999", ""));
        let comparison = if newer { ">" } else { "<" };
        scoped!(self, scope, false, {
            type Row = (
                String,
                Option<String>,
                Option<String>,
                Option<String>,
                Option<String>,
            );
            let rows: Vec<Row> = tuples!(scope,
                &format!("SELECT m.document,r.document,h.document,g.document,p.document FROM messages m
                 LEFT JOIN received_cache c ON c.message_id=m.id
                 LEFT JOIN provider_documents r ON r.key='reference:'||m.id
                 LEFT JOIN provider_documents h ON h.key='thread-headers:'||m.id
                 LEFT JOIN provider_documents g ON g.key='content:references:'||m.id
                 LEFT JOIN provider_documents p ON p.key='recent-body-retry:'||m.id
                     AND json_extract(p.document,'$.reference') IS r.document
                     AND json_extract(p.document,'$.observation') IS json_extract(g.document,'$.token')
                     AND json_extract(p.document,'$.expires_at')>?
                 WHERE json_extract(m.document,'$.received_at')>=? AND (json_extract(m.document,'$.received_at'),m.id){comparison}(?,?)
                 AND c.message_id IS NULL AND json_array_length(m.document,'$.folder_ids')>0
                 AND coalesce(json_extract(p.document,'$.retry_at'),0)<=?
                 ORDER BY json_extract(m.document,'$.received_at') DESC,m.id DESC LIMIT 24"),
                [now,cutoff,date,id,now],
                &format!("SELECT m.document,r.document,h.document,g.document,p.document FROM messages m
                 LEFT JOIN received_cache c ON c.account_id=m.account_id AND c.message_id=m.id
                 LEFT JOIN provider_documents r ON r.account_id=m.account_id AND r.key='reference:'||m.id
                 LEFT JOIN provider_documents h ON h.account_id=m.account_id AND h.key='thread-headers:'||m.id
                 LEFT JOIN provider_documents g ON g.account_id=m.account_id AND g.key='content:references:'||m.id
                 LEFT JOIN provider_documents p ON p.account_id=m.account_id AND p.key='recent-body-retry:'||m.id
                     AND (CASE WHEN p.key LIKE 'recent-body-retry:%' THEN p.document::jsonb->>'reference' END) IS NOT DISTINCT FROM r.document
                     AND (CASE WHEN p.key LIKE 'recent-body-retry:%' THEN p.document::jsonb->>'observation' END) IS NOT DISTINCT FROM
                         (CASE WHEN g.key LIKE 'content:references:%' THEN g.document::jsonb->>'token' END)
                     AND (CASE WHEN p.key LIKE 'recent-body-retry:%' THEN (p.document::jsonb->>'expires_at')::BIGINT END)>$5
                 WHERE m.account_id=$1 AND m.received_at>=$2 AND (m.received_at,m.id){comparison}($3,$4)
                 AND c.message_id IS NULL AND cardinality(m.folder_ids)>0
                 AND coalesce(CASE WHEN p.key LIKE 'recent-body-retry:%' THEN (p.document::jsonb->>'retry_at')::BIGINT END,0)<=$5
                 ORDER BY m.received_at DESC,m.id DESC LIMIT 24"),
                [&scope.account,cutoff,date,id,now],
                fetch_all
            );
            rows.into_iter()
                .map(|(raw, reference, headers, guard, retry)| {
                    let size = headers
                        .as_deref()
                        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
                        .and_then(|headers| {
                            headers.get("size").and_then(serde_json::Value::as_u64)
                        });
                    let guard: Option<ContentReferences> =
                        guard.as_deref().map(serde_json::from_str).transpose()?;
                    let primary_blocked = guard
                        .as_ref()
                        .zip(reference.as_ref())
                        .is_some_and(|(guard, reference)| guard.blocked.contains(reference));
                    Ok(RecentBodyCandidate {
                        message: serde_json::from_str(&raw)?,
                        reference,
                        size,
                        observation: guard.map(|guard| guard.token),
                        primary_blocked,
                        retry: retry.as_deref().map(serde_json::from_str).transpose()?,
                    })
                })
                .collect::<Result<Vec<_>>>()
        })
    }

    pub(crate) async fn save_recent_body_progress(
        &self,
        state_key: &str,
        state: &str,
        retries: &[(String, RecentBodyRetry)],
        prune_at: Option<i64>,
    ) -> Result<()> {
        scoped!(self, scope, true, {
            if let Some(now) = prune_at {
                write!(scope,
                    "DELETE FROM provider_documents WHERE key IN
                     (SELECT key FROM provider_documents WHERE key>='recent-body-retry:' AND key<'recent-body-retry;'
                      AND json_extract(document,'$.expires_at')<=? LIMIT 256)",[now],
                    r#"DELETE FROM provider_documents WHERE account_id=$1 AND key IN
                     (SELECT key FROM provider_documents WHERE account_id=$1 AND key COLLATE "C">='recent-body-retry:'
                      AND key COLLATE "C"<'recent-body-retry;' AND CASE WHEN key LIKE 'recent-body-retry:%' THEN (document::jsonb->>'expires_at')::BIGINT END<=$2 LIMIT 256)"#,
                    [&scope.account,now]);
            }
            let mut docs = Vec::with_capacity(retries.len() + 1);
            docs.push((state_key.to_owned(), state.to_owned()));
            for (id, retry) in retries {
                docs.push((
                    format!("recent-body-retry:{id}"),
                    serde_json::to_string(retry)?,
                ));
            }
            for (key, document) in docs {
                write!(scope,
                    "INSERT INTO provider_documents(key,document) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET document=excluded.document WHERE document<>excluded.document",
                    [&key,&document],
                    "INSERT INTO provider_documents(account_id,key,document) VALUES($1,$2,$3) ON CONFLICT(account_id,key) DO UPDATE SET document=excluded.document WHERE provider_documents.document<>excluded.document",
                    [&scope.account,&key,&document]);
            }
            Ok::<_, Error>(())
        })
    }
    #[cfg(test)]
    pub(crate) async fn put_cache(
        &self,
        message: &str,
        blob: &str,
        size: u64,
        budget: u64,
    ) -> Result<Vec<String>> {
        self.put_received_cache(message, blob, size, budget, None)
            .await
    }
    pub(crate) async fn put_received_cache(
        &self,
        message: &str,
        blob: &str,
        size: u64,
        budget: u64,
        retain_since: Option<&str>,
    ) -> Result<Vec<String>> {
        scoped!(self, scope, true, {
            scope
                .put_cache(message, blob, size, budget, retain_since)
                .await
        })
    }
    pub(crate) async fn cache_blob(&self, message: &str) -> Result<Option<String>> {
        transaction!(self, tx, local, false, {
            Ok(scalar!(
                local,
                tx,
                "SELECT blob_id FROM received_cache WHERE message_id=?",
                [message],
                "SELECT blob_id FROM received_cache WHERE account_id=$1 AND message_id=$2",
                [&self.account, message],
                fetch_optional
            ))
        })
    }
    pub(crate) async fn cache_blobs(&self) -> Result<Vec<String>> {
        transaction!(self, tx, local, false, {
            Ok(scalar!(
                local,
                tx,
                "SELECT blob_id FROM received_cache",
                [],
                "SELECT blob_id FROM received_cache WHERE account_id=$1",
                [&self.account],
                fetch_all
            ))
        })
    }
    pub(crate) async fn touch_cache(&self, message: &str) -> Result<()> {
        let at = now();
        transaction!(self, tx, local, true, {
            execute!(
                local,
                tx,
                "UPDATE received_cache SET last_access=? WHERE message_id=?",
                [&at, message],
                "UPDATE received_cache SET last_access=$1 WHERE account_id=$2 AND message_id=$3",
                [&at, &self.account, message]
            );
            tx.commit().await?;
            Ok(())
        })
    }
    pub(crate) async fn evict_received(&self) -> Result<()> {
        transaction!(self, tx, local, true, {
            execute!(
                local,
                tx,
                "DELETE FROM received_cache",
                [],
                "DELETE FROM received_cache WHERE account_id=$1",
                [&self.account]
            );
            tx.commit().await?;
            Ok(())
        })
    }
}
