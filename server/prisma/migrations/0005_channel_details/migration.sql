-- A description for channels, and how many seconds members wait between two messages (0 is off).
ALTER TABLE channels ADD COLUMN topic TEXT;
ALTER TABLE channels ADD COLUMN slowmode_seconds INTEGER NOT NULL DEFAULT 0;

-- When members last posted in channels with slowmode, in milliseconds since 1970.
CREATE TABLE channel_slowmode (
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  posted_at BIGINT NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);
