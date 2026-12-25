-- Voice channel settings. The defaults keep existing channels as they were.
ALTER TABLE channels ADD COLUMN user_limit INTEGER NOT NULL DEFAULT 0;
-- kbit/s. NULL lets clients use their best quality.
ALTER TABLE channels ADD COLUMN audio_bitrate INTEGER;
-- Clients see channels as they are stored, so the password itself is in its own table.
ALTER TABLE channels ADD COLUMN has_password INTEGER NOT NULL DEFAULT 0;
-- The member who made a temporary channel. It is deleted when nobody is in it.
ALTER TABLE channels ADD COLUMN temporary_owner_id TEXT;
-- Set on the one AFK channel: people without activity for this long are moved there.
ALTER TABLE channels ADD COLUMN afk_minutes INTEGER;

CREATE TABLE voice_channel_passwords (
  channel_id TEXT NOT NULL PRIMARY KEY,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL
);

-- Members muted or deafened by somebody else, in one channel or everywhere (an empty channel_id).
CREATE TABLE voice_restrictions (
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK(kind IN ('mute', 'deafen')),
  actor_id TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, channel_id, kind)
);

CREATE TABLE voice_whisper_blocks (
  user_id TEXT NOT NULL,
  blocked_user_id TEXT NOT NULL,
  PRIMARY KEY (user_id, blocked_user_id)
);

CREATE TRIGGER voice_forget_channel AFTER DELETE ON channels
BEGIN
  DELETE FROM voice_channel_passwords WHERE channel_id = OLD.id;
  DELETE FROM voice_restrictions WHERE channel_id = OLD.id;
END;
