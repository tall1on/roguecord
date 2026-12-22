-- When a device last used its inbox (Unix milliseconds). Existing devices start their period now.
ALTER TABLE dm_prekeys ADD COLUMN seen BIGINT NOT NULL DEFAULT 0;
UPDATE dm_prekeys SET seen = CAST(strftime('%s', 'now') AS INTEGER) * 1000;
