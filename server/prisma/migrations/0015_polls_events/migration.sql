-- A poll belongs to a message, whose text says the same for search, previews and older clients.
-- Times are milliseconds since 1970. Without ends_at a poll is open until somebody ends it.
CREATE TABLE polls (
  message_id TEXT NOT NULL PRIMARY KEY,
  question TEXT NOT NULL,
  answers TEXT NOT NULL,
  multiple INTEGER NOT NULL DEFAULT 0,
  anonymous INTEGER NOT NULL DEFAULT 0,
  results TEXT NOT NULL DEFAULT 'always' CHECK(results IN ('always', 'voted', 'end')),
  ends_at BIGINT,
  ended_at BIGINT,
  -- The message that says how it ended. Missing after the end if the server stopped in between.
  result_message_id TEXT
);
CREATE INDEX idx_polls_ends ON polls(ended_at, ends_at);

CREATE TABLE poll_votes (
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  answer INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, answer)
);
CREATE INDEX idx_poll_votes_answer ON poll_votes(message_id, answer);
CREATE INDEX idx_poll_votes_user ON poll_votes(user_id);

CREATE TRIGGER polls_forget_message AFTER DELETE ON messages BEGIN
  DELETE FROM polls WHERE message_id = OLD.id;
  DELETE FROM poll_votes WHERE message_id = OLD.id;
END;

-- starts_at and ends_at are those of the current or next time. A repeating event is counted from first_starts_at, in the
-- time zone of whoever planned it, so that it keeps its time of day when the clocks change.
CREATE TABLE events (
  id TEXT NOT NULL PRIMARY KEY,
  creator_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  channel_id TEXT,
  location TEXT,
  first_starts_at BIGINT NOT NULL,
  starts_at BIGINT NOT NULL,
  ends_at BIGINT,
  time_zone TEXT NOT NULL,
  recurrence TEXT CHECK(recurrence IN ('daily', 'weekly', 'biweekly', 'monthly_day', 'monthly_weekday')),
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned', 'running', 'over', 'cancelled')),
  reminder_minutes INTEGER,
  -- The start that people were already reminded of.
  reminded_for BIGINT,
  finished_at BIGINT,
  image_storage_provider TEXT,
  image_storage_key TEXT,
  image_storage_name TEXT,
  image_mime_type TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_events_status ON events(status, starts_at);
CREATE INDEX idx_events_channel ON events(channel_id);

CREATE TABLE event_interests (
  event_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX idx_event_interests_user ON event_interests(user_id);

CREATE TRIGGER event_interests_forget_event AFTER DELETE ON events BEGIN
  DELETE FROM event_interests WHERE event_id = OLD.id;
END;
-- Nobody can see them any more. They are deleted later, together with their pictures.
CREATE TRIGGER events_forget_channel AFTER DELETE ON channels BEGIN
  UPDATE events SET status = 'cancelled', finished_at = unixepoch() * 1000 WHERE channel_id = OLD.id AND status IN ('planned', 'running');
END;
CREATE TRIGGER polls_events_forget_user AFTER DELETE ON users BEGIN
  DELETE FROM poll_votes WHERE user_id = OLD.id;
  DELETE FROM event_interests WHERE user_id = OLD.id;
END;

-- Everybody who can write may also make polls, unless a server changes that.
UPDATE server_roles SET permissions = json_insert(permissions, '$[#]', 'create_polls')
  WHERE key = 'all_users' AND json_valid(permissions) AND json_type(permissions) = 'array' AND permissions NOT LIKE '%"create_polls"%';
