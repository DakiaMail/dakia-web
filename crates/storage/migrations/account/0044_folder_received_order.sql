-- Bound folder views (such as Sent) to an ordered index walk instead of scanning all messages.
CREATE TABLE message_folders(message_id TEXT NOT NULL,folder TEXT NOT NULL,received_at TEXT NOT NULL,PRIMARY KEY(message_id,folder));
CREATE INDEX message_folders_order ON message_folders(folder,received_at DESC,message_id DESC);
INSERT OR IGNORE INTO message_folders SELECT m.id,f.value,json_extract(m.document,'$.received_at') FROM messages m,json_each(m.document,'$.folder_ids') f;
CREATE TRIGGER message_folders_insert AFTER INSERT ON messages BEGIN
 INSERT OR IGNORE INTO message_folders SELECT NEW.id,f.value,json_extract(NEW.document,'$.received_at') FROM json_each(NEW.document,'$.folder_ids') f;
END;
CREATE TRIGGER message_folders_update AFTER UPDATE OF document ON messages
WHEN json_extract(OLD.document,'$.folder_ids') IS NOT json_extract(NEW.document,'$.folder_ids')
 OR json_extract(OLD.document,'$.received_at') IS NOT json_extract(NEW.document,'$.received_at')
BEGIN
 DELETE FROM message_folders WHERE message_id=OLD.id;
 INSERT OR IGNORE INTO message_folders SELECT NEW.id,f.value,json_extract(NEW.document,'$.received_at') FROM json_each(NEW.document,'$.folder_ids') f;
END;
CREATE TRIGGER message_folders_delete AFTER DELETE ON messages BEGIN
 DELETE FROM message_folders WHERE message_id=OLD.id;
END;
