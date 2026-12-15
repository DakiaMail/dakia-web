//! Only cached, account-local evidence can promote a message. The independent
//! timestamp keeps a later automatic acknowledgment out of conversation order.
use super::*;

impl MailboxTransaction<'_> {
    async fn last_exchange(&mut self, m: &Message) -> Result<Option<String>> {
        let address = m.sender.email.trim().to_ascii_lowercase();
        if !address.contains('@') {
            return Ok(None);
        }
        // A shared RFC reference or native thread plus proof we sent mail to
        // this exact participant. Never infer a reply from subject alone.
        Ok(value!(self,
            "SELECT max(r.observed_at) FROM thread_edges a JOIN thread_edges b ON a.edge=b.edge AND a.message_id<>b.message_id JOIN recipient_evidence r ON r.source_id='sent:'||b.message_id AND r.email=? WHERE a.message_id=?",
            [&address,&m.id],
            "SELECT max(r.observed_at) FROM thread_edges a JOIN thread_edges b ON a.account_id=b.account_id AND a.edge=b.edge AND a.message_id<>b.message_id JOIN recipient_evidence r ON r.account_id=b.account_id AND r.source_id='sent:'||b.message_id AND r.email_key=$2 WHERE a.account_id=$1 AND a.message_id=$3",
            [&self.account,&address,&m.id],fetch_one))
    }

    pub(super) async fn conversation_time(
        &mut self,
        m: &Message,
        c: &Classification,
    ) -> Result<Option<String>> {
        if c.kind != InboxKind::Personal {
            return Ok(None);
        }
        let manual = c.source != ClassificationSource::Automatic;
        if !manual && c.status != CategoryStatus::Ready {
            return Ok(None);
        }
        let exchange = self.last_exchange(m).await?;
        if !manual && c.conversation_at.is_none() && exchange.is_none() {
            return Ok(None);
        }
        Ok(Some(
            exchange.unwrap_or_default().max(m.received_at.clone()),
        ))
    }

    // Sent may arrive after the initial classification, even on another device.
    pub(super) async fn refresh_replies(&mut self, sent: &str) -> Result<()> {
        let rows: Vec<String>=value!(self,
            "SELECT DISTINCT m.document FROM thread_edges a JOIN thread_edges b ON a.edge=b.edge JOIN messages m ON m.id=b.message_id JOIN recipient_evidence r ON r.source_id='sent:'||a.message_id AND r.email=m.sender_key WHERE a.message_id=? AND b.message_id<>a.message_id AND json_extract(m.document,'$.classification.kind')='personal'",
            [sent],
            "SELECT DISTINCT m.document FROM thread_edges a JOIN thread_edges b ON a.account_id=b.account_id AND a.edge=b.edge JOIN messages m ON m.account_id=b.account_id AND m.id=b.message_id JOIN recipient_evidence r ON r.account_id=a.account_id AND r.source_id='sent:'||a.message_id AND r.email_key=m.sender_key WHERE a.account_id=$1 AND a.message_id=$2 AND b.message_id<>a.message_id AND m.document::jsonb#>>'{classification,kind}'='personal'",
            [&self.account,sent],fetch_all);
        for raw in rows {
            let mut m: Message = serde_json::from_str(&raw)?;
            let previous = m.classification.clone();
            self.apply_classification(&mut m, None).await?;
            if m.classification != previous {
                m.revision = m.revision.checked_add(1).ok_or(Error::Invalid)?;
                self.store_message(&m).await?;
                self.event(m.revision, "message_changed", &m.id).await?;
            }
        }
        Ok(())
    }
}
