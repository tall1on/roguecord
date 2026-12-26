-- Custom emoji, stickers and sounds. The file never changes, only what is written here.
CREATE TABLE expressions (
  id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('emoji', 'sticker', 'sound')),
  name TEXT NOT NULL COLLATE NOCASE,
  -- A related emoji of stickers and sounds.
  emoji TEXT,
  -- Percent, of sounds only.
  volume INTEGER NOT NULL DEFAULT 100,
  animated INTEGER NOT NULL DEFAULT 0,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_provider TEXT NOT NULL CHECK(storage_provider IN ('data_dir', 's3')),
  storage_key TEXT,
  storage_name TEXT NOT NULL UNIQUE,
  creator_id TEXT NOT NULL,
  -- Milliseconds since 1970.
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX idx_expressions_kind_name ON expressions(kind, name);

-- Which sticker a message is. Its name is in the text of the message, so it outlives the sticker.
CREATE TABLE message_stickers (
  message_id TEXT NOT NULL PRIMARY KEY,
  sticker_id TEXT NOT NULL
);
CREATE TRIGGER message_stickers_forget_message AFTER DELETE ON messages
  BEGIN DELETE FROM message_stickers WHERE message_id = OLD.id; END;

-- New for everybody in a call.
UPDATE server_roles SET permissions = json_insert(permissions, '$[#]', 'use_soundboard')
  WHERE key = 'all_users' AND json_valid(permissions) AND json_type(permissions) = 'array' AND permissions NOT LIKE '%"use_soundboard"%';
