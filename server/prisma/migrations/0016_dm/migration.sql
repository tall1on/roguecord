-- Encrypted files between members, until everybody has them or their time is over. The files are in the data folder,
-- under their random names. `owner` is a fingerprint, times are milliseconds since 1970.
CREATE TABLE dm_files (
  name TEXT NOT NULL PRIMARY KEY,
  owner TEXT NOT NULL,
  size INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT 0,
  created BIGINT NOT NULL,
  expires BIGINT NOT NULL
);
CREATE INDEX dm_files_owner ON dm_files(owner);
CREATE INDEX dm_files_expires ON dm_files(expires);

-- What this server relays for private messages besides text. Sizes are megabytes.
ALTER TABLE servers ADD COLUMN dm_files INTEGER NOT NULL DEFAULT 1;
ALTER TABLE servers ADD COLUMN dm_calls INTEGER NOT NULL DEFAULT 1;
ALTER TABLE servers ADD COLUMN dm_file_size INTEGER NOT NULL DEFAULT 25;
ALTER TABLE servers ADD COLUMN dm_file_quota INTEGER NOT NULL DEFAULT 250;
ALTER TABLE servers ADD COLUMN dm_file_days INTEGER NOT NULL DEFAULT 30;
-- Existing servers only do this once an admin turns it on.
UPDATE servers SET dm_files = 0, dm_calls = 0;
