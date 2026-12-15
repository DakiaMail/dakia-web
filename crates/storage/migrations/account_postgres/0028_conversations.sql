CREATE INDEX messages_conversation_activity ON messages(account_id,(document::jsonb#>>'{classification,conversation_at}') DESC,id COLLATE "C" DESC)
WHERE document::jsonb#>>'{classification,conversation_at}' IS NOT NULL;
CREATE INDEX messages_sender_recent ON messages(account_id,sender_key,received_at DESC);
