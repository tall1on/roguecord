-- Who may join. Existing servers stay open to everyone with the address.
ALTER TABLE servers ADD COLUMN join_mode TEXT NOT NULL DEFAULT 'open' CHECK(join_mode IN ('open', 'invite', 'password'));
ALTER TABLE servers ADD COLUMN join_password TEXT;
-- After a kick or ban the account stays, but needs what newcomers need to get in again.
ALTER TABLE users ADD COLUMN must_rejoin INTEGER NOT NULL DEFAULT 0;

-- Times are milliseconds since 1970. NULL means never expires, or as often as wanted.
CREATE TABLE invites (
  id TEXT NOT NULL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  creator_id TEXT NOT NULL,
  role_ids TEXT NOT NULL DEFAULT '[]',
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at BIGINT,
  last_used_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_invites_creator ON invites(creator_id);

-- The id is the first part of the key, to find it. Only a hash of the rest is kept.
CREATE TABLE privilege_keys (
  id TEXT NOT NULL PRIMARY KEY,
  hash TEXT NOT NULL,
  role_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  note TEXT,
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_privilege_keys_role ON privilege_keys(role_id);
CREATE TRIGGER privilege_keys_forget_role AFTER DELETE ON server_roles
  BEGIN DELETE FROM privilege_keys WHERE role_id = OLD.id; END;

-- An empty channel_id is the setting for the whole server. NULL means like the server, or the default.
-- muted_until: NULL is not muted, 0 is muted for good.
CREATE TABLE notification_settings (
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL DEFAULT '',
  level TEXT CHECK(level IN ('all', 'mentions', 'none')),
  suppress_everyone INTEGER,
  muted_until BIGINT,
  PRIMARY KEY (user_id, channel_id)
);
CREATE INDEX idx_notification_settings_channel ON notification_settings(channel_id);
CREATE TRIGGER notification_settings_forget_channel AFTER DELETE ON channels
  BEGIN DELETE FROM notification_settings WHERE channel_id = OLD.id; END;
CREATE TRIGGER notification_settings_forget_user AFTER DELETE ON users
  BEGIN DELETE FROM notification_settings WHERE user_id = OLD.id; END;
