-- Rules that check messages and names. `config` depends on the kind, see src/automod/rules.ts.
CREATE TABLE automod_rules (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('words', 'spam', 'links')),
  enabled INTEGER NOT NULL DEFAULT 1,
  config TEXT NOT NULL,
  exempt_role_ids TEXT NOT NULL DEFAULT '[]',
  exempt_channel_ids TEXT NOT NULL DEFAULT '[]',
  block INTEGER NOT NULL DEFAULT 1,
  alert_channel_id TEXT,
  timeout_seconds INTEGER,
  message TEXT,
  created_at BIGINT NOT NULL
);

-- Raid protection, rules for new members, questions and welcome, one row each. Nothing is stored until somebody
-- changes it, and without a row everything is as it was before, see src/community/settings.ts.
CREATE TABLE community_settings (
  name TEXT NOT NULL PRIMARY KEY,
  value TEXT NOT NULL
);

-- What a new member still has to do. While 'rules' is there, they can only read. Members from before have no rows.
CREATE TABLE member_steps (
  user_id TEXT NOT NULL,
  step TEXT NOT NULL CHECK(step IN ('rules', 'questions', 'welcome')),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, step)
);
CREATE INDEX idx_member_steps_step ON member_steps(step);

-- What members chose in the questions, to know which roles they got from it.
CREATE TABLE onboarding_answers (
  user_id TEXT NOT NULL,
  choice_id TEXT NOT NULL,
  PRIMARY KEY (user_id, choice_id)
);

CREATE TRIGGER automod_forget_alert_channel AFTER DELETE ON channels
  BEGIN UPDATE automod_rules SET alert_channel_id = NULL WHERE alert_channel_id = OLD.id; END;
CREATE TRIGGER community_forget_user AFTER DELETE ON users
BEGIN
  DELETE FROM member_steps WHERE user_id = OLD.id;
  DELETE FROM onboarding_answers WHERE user_id = OLD.id;
END;
