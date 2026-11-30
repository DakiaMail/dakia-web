CREATE TABLE message_folders(account_id TEXT NOT NULL,message_id TEXT NOT NULL,folder TEXT NOT NULL,received_at TEXT NOT NULL,PRIMARY KEY(account_id,message_id,folder),FOREIGN KEY(account_id,message_id) REFERENCES messages(account_id,id) ON DELETE CASCADE);
CREATE INDEX message_folders_order ON message_folders(account_id,folder,received_at DESC,message_id COLLATE "C" DESC);
INSERT INTO message_folders SELECT m.account_id,m.id,f,m.received_at FROM messages m CROSS JOIN LATERAL unnest(m.folder_ids) f ON CONFLICT DO NOTHING;
CREATE FUNCTION refresh_message_folders() RETURNS TRIGGER LANGUAGE plpgsql SET search_path=dakia_mail,pg_catalog AS $$ BEGIN
 DELETE FROM message_folders WHERE account_id=NEW.account_id AND message_id=NEW.id;
 INSERT INTO message_folders SELECT NEW.account_id,NEW.id,f,NEW.received_at FROM unnest(NEW.folder_ids) f ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER message_folders_insert AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION refresh_message_folders();
CREATE TRIGGER message_folders_update AFTER UPDATE OF document ON messages FOR EACH ROW WHEN (OLD.folder_ids IS DISTINCT FROM NEW.folder_ids OR OLD.received_at IS DISTINCT FROM NEW.received_at) EXECUTE FUNCTION refresh_message_folders();
