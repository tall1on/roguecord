ALTER TABLE messages ADD COLUMN edited_at DATETIME;
ALTER TABLE messages ADD COLUMN pinned_at DATETIME;
ALTER TABLE messages ADD COLUMN pinned_by TEXT;

CREATE INDEX idx_messages_channel_created ON messages(channel_id, created_at);
CREATE INDEX idx_messages_user_created ON messages(user_id, created_at);
CREATE INDEX idx_messages_created ON messages(created_at);
CREATE INDEX idx_messages_pinned ON messages(channel_id, pinned_at) WHERE pinned_at IS NOT NULL;

-- Full text search. The index stores no texts, only which words are in which entry. Entries have numbers of their own,
-- in the order of time, because the row numbers of messages can change with VACUUM.
CREATE TABLE message_search_entries (
  id INTEGER PRIMARY KEY,
  message_id TEXT NOT NULL UNIQUE
);
CREATE VIRTUAL TABLE message_search USING fts5(
  content, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2', prefix='2 3'
);

INSERT INTO message_search_entries (message_id) SELECT id FROM messages WHERE id IS NOT NULL ORDER BY created_at, rowid;
INSERT INTO message_search (rowid, content)
  SELECT e.id, m.content FROM message_search_entries e JOIN messages m ON m.id = e.message_id ORDER BY e.id;

CREATE TRIGGER message_search_insert AFTER INSERT ON messages BEGIN
  INSERT INTO message_search_entries (message_id) VALUES (NEW.id);
  INSERT INTO message_search (rowid, content) SELECT id, NEW.content FROM message_search_entries WHERE message_id = NEW.id;
END;
CREATE TRIGGER message_search_update AFTER UPDATE OF content ON messages BEGIN
  UPDATE message_search SET content = NEW.content WHERE rowid = (SELECT id FROM message_search_entries WHERE message_id = NEW.id);
END;
CREATE TRIGGER message_search_delete AFTER DELETE ON messages BEGIN
  DELETE FROM message_search WHERE rowid = (SELECT id FROM message_search_entries WHERE message_id = OLD.id);
  DELETE FROM message_search_entries WHERE message_id = OLD.id;
END;
