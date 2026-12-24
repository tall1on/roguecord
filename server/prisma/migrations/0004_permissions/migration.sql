-- Allows or denies permissions to a role or one member in a category or channel.
CREATE TABLE channel_permission_overrides (
  target_type TEXT NOT NULL CHECK(target_type IN ('category', 'channel')),
  target_id TEXT NOT NULL,
  subject_type TEXT NOT NULL CHECK(subject_type IN ('role', 'member')),
  subject_id TEXT NOT NULL,
  allow TEXT NOT NULL DEFAULT '[]',
  deny TEXT NOT NULL DEFAULT '[]',
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (target_type, target_id, subject_type, subject_id)
);
CREATE INDEX idx_channel_permission_overrides_subject ON channel_permission_overrides(subject_type, subject_id);

-- Moderating members became separate permissions.
UPDATE server_roles SET permissions = replace(permissions, '"moderate_members"',
  '"kick_members","ban_members","timeout_members","view_member_ips"') WHERE permissions LIKE '%"moderate_members"%';

-- The role of all members had no permissions. Give it what everybody could do so far, so that nothing changes.
UPDATE server_roles SET permissions = '["view_channel","read_message_history","send_messages","attach_files","embed_links","add_reactions","create_invites","change_nickname","connect","speak","stream_video","share_screen","use_voice_activity","whisper"]'
  WHERE key = 'all_users';
