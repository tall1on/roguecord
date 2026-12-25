-- Whether all members may mention a role. Without it that needs the permission to mention everyone, so nothing changes.
ALTER TABLE server_roles ADD COLUMN mentionable INTEGER NOT NULL DEFAULT 0;

-- What each message mentions, as decided when it was sent.
CREATE TABLE message_mentions (
  message_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('user', 'role', 'everyone')),
  target_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (message_id, kind, target_id)
);

-- Whom a message notified. Together with the read state this gives the unread mentions.
CREATE TABLE mention_recipients (
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  PRIMARY KEY (user_id, channel_id, message_id)
);
CREATE INDEX idx_mention_recipients_message ON mention_recipients(message_id);

CREATE TRIGGER message_mentions_cleanup AFTER DELETE ON messages BEGIN
  DELETE FROM message_mentions WHERE message_id = OLD.id;
  DELETE FROM mention_recipients WHERE message_id = OLD.id;
END;
