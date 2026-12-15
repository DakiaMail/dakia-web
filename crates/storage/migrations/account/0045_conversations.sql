CREATE INDEX messages_conversation_activity ON messages(json_extract(document,'$.classification.conversation_at') DESC,id DESC)
WHERE json_extract(document,'$.classification.conversation_at') IS NOT NULL;
CREATE INDEX messages_sender_recent ON messages(sender_key,json_extract(document,'$.received_at') DESC);
