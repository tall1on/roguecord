-- Shown instead of the account name. Everybody starts without one.
ALTER TABLE users ADD COLUMN nickname TEXT;

-- Milliseconds since 1970. Bans without it, so all that exist already, stay until somebody lifts them.
ALTER TABLE ban_rules ADD COLUMN expires_at BIGINT;

CREATE TABLE member_timeouts (
  user_id TEXT NOT NULL PRIMARY KEY,
  until BIGINT NOT NULL,
  reason TEXT,
  moderator_user_id TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  target_name TEXT,
  reason TEXT,
  details TEXT NOT NULL DEFAULT '{}',
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_audit_log_actor ON audit_log(actor_id);
CREATE INDEX idx_audit_log_target ON audit_log(target_id);
CREATE INDEX idx_audit_log_action ON audit_log(action);
CREATE INDEX idx_audit_log_created ON audit_log(created_at);

CREATE TABLE complaints (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  reporter_user_id TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  channel_id TEXT,
  message_id TEXT,
  -- The message as it was reported, because it can be gone when somebody looks.
  message_content TEXT,
  message_attachments INTEGER NOT NULL DEFAULT 0,
  message_created_at TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved', 'dismissed')),
  handled_by_user_id TEXT,
  handled_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_complaints_status ON complaints(status, id);
CREATE INDEX idx_complaints_reporter ON complaints(reporter_user_id, created_at);
-- One open complaint per pair.
CREATE UNIQUE INDEX idx_complaints_open_pair ON complaints(reporter_user_id, target_user_id) WHERE status = 'open';
