CREATE TABLE ban_rules (
  id TEXT NOT NULL PRIMARY KEY,
  target_user_id TEXT,
  target_public_key TEXT,
  target_ip TEXT,
  blacklist_identity INTEGER NOT NULL DEFAULT 1,
  blacklist_ip INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  moderator_user_id TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME,
  FOREIGN KEY (target_user_id) REFERENCES users(id),
  FOREIGN KEY (moderator_user_id) REFERENCES users(id)
);

CREATE TABLE categories (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE channel_read_states (
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  last_read_message_id TEXT,
  last_read_message_created_at DATETIME,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, channel_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (channel_id) REFERENCES channels(id),
  FOREIGN KEY (last_read_message_id) REFERENCES messages(id)
);

CREATE TABLE channels (
  id TEXT NOT NULL PRIMARY KEY,
  category_id TEXT,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('text', 'voice', 'rss', 'folder', 'drive')),
  position INTEGER NOT NULL DEFAULT 0,
  feed_url TEXT,
  FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE TABLE dm_members (
  uid TEXT NOT NULL PRIMARY KEY, fingerprint TEXT NOT NULL, kem TEXT NOT NULL, proof TEXT NOT NULL
);

CREATE TABLE dm_prekeys (
  owner TEXT NOT NULL PRIMARY KEY, device TEXT NOT NULL, batch TEXT NOT NULL,
  signature TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE dm_queue (
  sender TEXT NOT NULL, recipient TEXT NOT NULL, id TEXT NOT NULL,
  body TEXT NOT NULL, expires BIGINT NOT NULL, PRIMARY KEY(sender,recipient,id)
);

CREATE TABLE drive_geocode_cache (
  cache_key TEXT NOT NULL PRIMARY KEY,
  results_json TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE drive_track_runs (
  id TEXT NOT NULL PRIMARY KEY,
  track_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  started_at BIGINT NOT NULL,
  finished_at BIGINT,
  next_gate INTEGER NOT NULL DEFAULT 0,
  gates_total INTEGER NOT NULL DEFAULT 0,
  gate_times_json TEXT NOT NULL DEFAULT '[]',
  distance_m INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  avg_speed_mps REAL,
  max_speed_mps REAL,
  recording_storage_provider TEXT,
  recording_storage_key TEXT,
  recording_storage_name TEXT,
  recording_mime_type TEXT,
  recording_size_bytes BIGINT,
  recording_duration_ms INTEGER,
  recording_created_at BIGINT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'finished', 'abandoned')),
  updated_at BIGINT NOT NULL,
  FOREIGN KEY (track_id) REFERENCES drive_tracks(id) ON DELETE CASCADE
);

CREATE TABLE drive_track_votes (
  track_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  value INTEGER NOT NULL CHECK(value IN (-1, 1)),
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (track_id, user_id),
  FOREIGN KEY (track_id) REFERENCES drive_tracks(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE drive_tracks (
  id TEXT NOT NULL PRIMARY KEY,
  family_id TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  owner_user_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  distance_m INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(id)
);

CREATE TABLE folder_channel_files (
  id TEXT NOT NULL PRIMARY KEY,
  channel_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  storage_name TEXT NOT NULL,
  storage_provider TEXT NOT NULL DEFAULT 'data_dir',
  storage_key TEXT,
  mime_type TEXT,
  size_bytes BIGINT NOT NULL,
  uploader_user_id TEXT NOT NULL,
  migrated_to_s3_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (channel_id) REFERENCES channels(id),
  FOREIGN KEY (uploader_user_id) REFERENCES users(id)
);

CREATE TABLE message_attachments (
  id TEXT NOT NULL PRIMARY KEY,
  message_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  storage_name TEXT NOT NULL,
  storage_provider TEXT NOT NULL DEFAULT 'data_dir',
  storage_key TEXT,
  mime_type TEXT,
  size_bytes BIGINT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (message_id) REFERENCES messages(id)
);

CREATE TABLE message_reactions (
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (message_id, user_id, emoji),
  FOREIGN KEY (message_id) REFERENCES messages(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE messages (
  id TEXT NOT NULL PRIMARY KEY,
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  content TEXT NOT NULL,
  reply_to_message_id TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (channel_id) REFERENCES channels(id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (reply_to_message_id) REFERENCES messages(id)
);

CREATE TABLE moderation_actions (
  id TEXT NOT NULL PRIMARY KEY,
  target_user_id TEXT NOT NULL,
  moderator_user_id TEXT NOT NULL,
  action_type TEXT NOT NULL CHECK(action_type IN ('kick', 'ban')),
  reason TEXT,
  delete_mode TEXT NOT NULL DEFAULT 'none' CHECK(delete_mode IN ('none', 'hours', 'all')),
  delete_hours INTEGER,
  blacklist_identity INTEGER NOT NULL DEFAULT 0,
  blacklist_ip INTEGER NOT NULL DEFAULT 0,
  target_ip TEXT,
  enforced INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  enforced_at DATETIME,
  FOREIGN KEY (target_user_id) REFERENCES users(id),
  FOREIGN KEY (moderator_user_id) REFERENCES users(id)
);

CREATE TABLE rss_channel_items (
  channel_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  content_fingerprint TEXT,
  message_id TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (channel_id, item_key),
  FOREIGN KEY (channel_id) REFERENCES channels(id),
  FOREIGN KEY (message_id) REFERENCES messages(id)
);

CREATE TABLE server_roles (
  id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_deletable INTEGER NOT NULL DEFAULT 1,
  permissions TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (server_id) REFERENCES servers(id)
);

CREATE TABLE servers (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'My Server',
  icon_path TEXT,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  rules_channel_id TEXT,
  welcome_channel_id TEXT,
  storage_type TEXT NOT NULL DEFAULT 'data_dir',
  storage_provider TEXT NOT NULL DEFAULT 'generic_s3',
  storage_provider_url TEXT,
  s3_endpoint TEXT,
  s3_region TEXT,
  s3_bucket TEXT,
  s3_access_key TEXT,
  s3_secret_key TEXT,
  s3_prefix TEXT,
  storage_last_error TEXT,
  storage_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  storage_migration_status TEXT NOT NULL DEFAULT 'idle',
  storage_migration_target TEXT,
  storage_migration_total INTEGER NOT NULL DEFAULT 0,
  storage_migration_done INTEGER NOT NULL DEFAULT 0,
  storage_migration_message TEXT,
  storage_migration_started_at DATETIME,
  storage_migration_updated_at DATETIME
);

CREATE TABLE user_server_roles (
  user_id TEXT NOT NULL,
  server_role_id TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, server_role_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (server_role_id) REFERENCES server_roles(id)
);

CREATE TABLE users (
  id TEXT NOT NULL PRIMARY KEY,
  username TEXT NOT NULL,
  public_key TEXT NOT NULL,
  avatar_url TEXT,
  avatar_mime_type TEXT,
  avatar_storage_provider TEXT,
  avatar_storage_key TEXT,
  avatar_storage_name TEXT,
  driver_avatar_url TEXT,
  driver_avatar_mime_type TEXT,
  driver_avatar_storage_provider TEXT,
  driver_avatar_storage_key TEXT,
  driver_avatar_storage_name TEXT,
  status_emoji TEXT,
  status_text TEXT,
  last_ip TEXT,
  presence_status TEXT NOT NULL DEFAULT 'online',
  role TEXT DEFAULT 'user',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  public_key_id TEXT
);

CREATE UNIQUE INDEX users_public_key_key ON users(public_key);

CREATE UNIQUE INDEX dm_members_fingerprint_key ON dm_members(fingerprint);

CREATE INDEX dm_expiry ON dm_queue(expires);

CREATE TRIGGER dm_forget_device AFTER DELETE ON dm_members
  BEGIN DELETE FROM dm_prekeys WHERE owner=OLD.fingerprint; END;

CREATE INDEX dm_inbox ON dm_queue(recipient,expires);

CREATE INDEX idx_ban_rules_identity ON ban_rules(target_user_id, target_public_key, active);

CREATE INDEX idx_ban_rules_ip ON ban_rules(target_ip, active);

CREATE INDEX idx_channel_read_states_channel ON channel_read_states(channel_id);

CREATE INDEX idx_channel_read_states_user ON channel_read_states(user_id);

CREATE INDEX idx_channels_category_position ON channels(category_id, position);

CREATE INDEX idx_channels_position ON channels(position);

CREATE INDEX idx_drive_geocode_cache_expiry ON drive_geocode_cache(expires_at);

CREATE INDEX idx_drive_track_runs_active ON drive_track_runs(channel_id, status);

CREATE INDEX idx_drive_track_runs_track ON drive_track_runs(track_id);

CREATE INDEX idx_drive_track_votes_track ON drive_track_votes(track_id);

CREATE INDEX idx_drive_tracks_family ON drive_tracks(family_id, version);

CREATE INDEX idx_drive_tracks_updated ON drive_tracks(updated_at);

CREATE INDEX idx_folder_channel_files_channel_id ON folder_channel_files(channel_id);

CREATE INDEX idx_folder_channel_files_storage_provider ON folder_channel_files(storage_provider);

CREATE INDEX idx_folder_channel_files_uploader_id ON folder_channel_files(uploader_user_id);

CREATE INDEX idx_message_attachments_message_id ON message_attachments(message_id);

CREATE INDEX idx_message_attachments_storage_provider ON message_attachments(storage_provider);

CREATE INDEX idx_message_reactions_emoji ON message_reactions(emoji);

CREATE INDEX idx_message_reactions_message_id ON message_reactions(message_id);

CREATE INDEX idx_message_reactions_user_id ON message_reactions(user_id);

CREATE INDEX idx_moderation_actions_target_enforced ON moderation_actions(target_user_id, enforced);

CREATE UNIQUE INDEX idx_rss_channel_items_channel_content_fingerprint
    ON rss_channel_items(channel_id, content_fingerprint)
    WHERE content_fingerprint IS NOT NULL;

CREATE UNIQUE INDEX idx_server_roles_server_key ON server_roles(server_id, key);

CREATE INDEX idx_server_roles_server_position ON server_roles(server_id, position);

CREATE INDEX idx_user_server_roles_role_id ON user_server_roles(server_role_id);

CREATE INDEX idx_user_server_roles_user_id ON user_server_roles(user_id);

CREATE INDEX idx_users_public_key ON users(public_key);

CREATE UNIQUE INDEX idx_users_public_key_id ON users(public_key_id);

CREATE INDEX idx_users_username ON users(username COLLATE NOCASE);
