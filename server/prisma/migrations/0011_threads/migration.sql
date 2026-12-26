-- Threads and forums are new types of channels. SQLite cannot change a CHECK, so the table is written again.
PRAGMA foreign_keys=OFF;
BEGIN;

CREATE TABLE channels_new (
  id TEXT NOT NULL PRIMARY KEY,
  category_id TEXT,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('text', 'voice', 'rss', 'folder', 'drive', 'forum', 'thread')),
  position INTEGER NOT NULL DEFAULT 0,
  feed_url TEXT,
  topic TEXT,
  slowmode_seconds INTEGER NOT NULL DEFAULT 0,
  user_limit INTEGER NOT NULL DEFAULT 0,
  audio_bitrate INTEGER,
  has_password INTEGER NOT NULL DEFAULT 0,
  temporary_owner_id TEXT,
  afk_minutes INTEGER,
  -- Whether posts in this forum need a tag.
  tag_required INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (category_id) REFERENCES categories(id)
);
INSERT INTO channels_new (id, category_id, name, type, position, feed_url, topic, slowmode_seconds, user_limit, audio_bitrate, has_password, temporary_owner_id, afk_minutes)
  SELECT id, category_id, name, type, position, feed_url, topic, slowmode_seconds, user_limit, audio_bitrate, has_password, temporary_owner_id, afk_minutes
  FROM channels ORDER BY rowid;
DROP TABLE channels;
ALTER TABLE channels_new RENAME TO channels;

CREATE INDEX idx_channels_category_position ON channels(category_id, position);
CREATE INDEX idx_channels_position ON channels(position);
-- The channel list is read often, and there can be thousands of threads.
CREATE INDEX idx_channels_listed ON channels(type) WHERE type <> 'thread';
CREATE TRIGGER voice_forget_channel AFTER DELETE ON channels
BEGIN
  DELETE FROM voice_channel_passwords WHERE channel_id = OLD.id;
  DELETE FROM voice_restrictions WHERE channel_id = OLD.id;
END;
CREATE TRIGGER notification_settings_forget_channel AFTER DELETE ON channels
  BEGIN DELETE FROM notification_settings WHERE channel_id = OLD.id; END;

-- What a thread has besides its row in channels. Times are milliseconds since 1970.
CREATE TABLE threads (
  channel_id TEXT NOT NULL PRIMARY KEY,
  parent_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  -- The message of the channel it belongs to, or the first message of a post in a forum.
  starter_message_id TEXT,
  created_at BIGINT NOT NULL,
  last_activity_at BIGINT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  auto_archive_minutes INTEGER NOT NULL DEFAULT 4320,
  locked INTEGER NOT NULL DEFAULT 0,
  pinned_at BIGINT
);
CREATE INDEX idx_threads_activity ON threads(parent_id, last_activity_at, channel_id);
CREATE INDEX idx_threads_created ON threads(parent_id, created_at, channel_id);
CREATE INDEX idx_threads_archived ON threads(parent_id, archived, last_activity_at, channel_id);
CREATE INDEX idx_threads_pinned ON threads(parent_id, pinned_at) WHERE pinned_at IS NOT NULL;
CREATE INDEX idx_threads_idle ON threads(auto_archive_minutes, last_activity_at) WHERE archived = 0;
CREATE INDEX idx_threads_creator ON threads(creator_id, created_at);
CREATE UNIQUE INDEX idx_threads_starter ON threads(starter_message_id) WHERE starter_message_id IS NOT NULL;

CREATE TABLE thread_followers (
  user_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  PRIMARY KEY (user_id, thread_id)
);
CREATE INDEX idx_thread_followers_thread ON thread_followers(thread_id);

CREATE TABLE forum_tags (
  id TEXT NOT NULL PRIMARY KEY,
  channel_id TEXT NOT NULL,
  name TEXT NOT NULL,
  emoji TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_forum_tags_channel ON forum_tags(channel_id, position);

CREATE TABLE thread_tags (
  thread_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (thread_id, tag_id)
);
CREATE INDEX idx_thread_tags_tag ON thread_tags(tag_id);

-- Whatever writes or deletes messages, the numbers stay right, and a new message opens an archived thread again.
CREATE TRIGGER threads_count_message AFTER INSERT ON messages BEGIN
  UPDATE threads SET message_count = message_count + 1, archived = 0,
    last_activity_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE channel_id = NEW.channel_id;
END;
CREATE TRIGGER threads_uncount_message AFTER DELETE ON messages BEGIN
  UPDATE threads SET message_count = max(0, message_count - 1) WHERE channel_id = OLD.channel_id;
  UPDATE threads SET starter_message_id = NULL WHERE starter_message_id = OLD.id;
END;
CREATE TRIGGER threads_forget_channel AFTER DELETE ON channels BEGIN
  DELETE FROM threads WHERE channel_id = OLD.id;
  DELETE FROM thread_followers WHERE thread_id = OLD.id;
  DELETE FROM thread_tags WHERE thread_id = OLD.id;
  DELETE FROM forum_tags WHERE channel_id = OLD.id;
END;
CREATE TRIGGER threads_forget_tag AFTER DELETE ON forum_tags
  BEGIN DELETE FROM thread_tags WHERE tag_id = OLD.id; END;
CREATE TRIGGER threads_forget_user AFTER DELETE ON users
  BEGIN DELETE FROM thread_followers WHERE user_id = OLD.id; END;

-- Whoever may write in a channel may also create threads there and write in them, and nobody else: what was read-only stays so.
UPDATE server_roles SET permissions = replace(permissions, '"send_messages"', '"send_messages","create_threads","send_messages_in_threads"')
  WHERE permissions LIKE '%"send_messages"%';
UPDATE channel_permission_overrides SET allow = replace(allow, '"send_messages"', '"send_messages","create_threads","send_messages_in_threads"')
  WHERE allow LIKE '%"send_messages"%';
UPDATE channel_permission_overrides SET deny = replace(deny, '"send_messages"', '"send_messages","create_threads","send_messages_in_threads"')
  WHERE deny LIKE '%"send_messages"%';

COMMIT;
PRAGMA foreign_keys=ON;
