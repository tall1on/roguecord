-- Accounts that a program uses. The RSS bot is known by its role.
ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0;

CREATE TABLE bots (
  user_id TEXT NOT NULL PRIMARY KEY,
  token_hash TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT
);

CREATE TABLE bot_commands (
  bot_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bot_id, name)
);

CREATE TABLE webhooks (
  id TEXT NOT NULL PRIMARY KEY,
  channel_id TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar TEXT,
  avatar_mime_type TEXT,
  avatar_version TEXT,
  token_hash TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT
);
CREATE INDEX idx_webhooks_channel ON webhooks(channel_id);
CREATE TRIGGER webhooks_forget_channel AFTER DELETE ON channels BEGIN
  DELETE FROM webhooks WHERE channel_id = OLD.id;
END;

-- Which webhook a message came from and the name it had, or the command it answers.
CREATE TABLE message_origins (
  message_id TEXT NOT NULL PRIMARY KEY,
  webhook_id TEXT,
  name TEXT,
  avatar_url TEXT,
  command TEXT,
  command_user_id TEXT
);
CREATE TRIGGER message_origins_forget_message AFTER DELETE ON messages BEGIN
  DELETE FROM message_origins WHERE message_id = OLD.id;
END;

CREATE TABLE message_embeds (
  message_id TEXT NOT NULL PRIMARY KEY,
  embeds TEXT NOT NULL,
  search_text TEXT NOT NULL
);
CREATE TRIGGER message_embeds_forget_message AFTER DELETE ON messages BEGIN
  DELETE FROM message_embeds WHERE message_id = OLD.id;
END;

-- The search finds a message by the words in its embeds too.
CREATE TRIGGER message_embeds_search_insert AFTER INSERT ON message_embeds BEGIN
  UPDATE message_search SET content = (SELECT content FROM messages WHERE id = NEW.message_id) || char(10) || NEW.search_text
    WHERE rowid = (SELECT e.id FROM message_search_entries e JOIN messages m ON m.id = e.message_id WHERE e.message_id = NEW.message_id);
END;
CREATE TRIGGER message_embeds_search_update AFTER UPDATE ON message_embeds BEGIN
  UPDATE message_search SET content = (SELECT content FROM messages WHERE id = NEW.message_id) || char(10) || NEW.search_text
    WHERE rowid = (SELECT e.id FROM message_search_entries e JOIN messages m ON m.id = e.message_id WHERE e.message_id = NEW.message_id);
END;
CREATE TRIGGER message_embeds_search_delete AFTER DELETE ON message_embeds BEGIN
  UPDATE message_search SET content = (SELECT content FROM messages WHERE id = OLD.message_id)
    WHERE rowid = (SELECT e.id FROM message_search_entries e JOIN messages m ON m.id = e.message_id WHERE e.message_id = OLD.message_id);
END;
DROP TRIGGER message_search_update;
CREATE TRIGGER message_search_update AFTER UPDATE OF content ON messages BEGIN
  UPDATE message_search SET content = NEW.content || COALESCE((SELECT char(10) || search_text FROM message_embeds WHERE message_id = NEW.id), '')
    WHERE rowid = (SELECT id FROM message_search_entries WHERE message_id = NEW.id);
END;
