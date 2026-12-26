-- The tag that members can wear to show off this server. Without a text there is none.
ALTER TABLE servers ADD COLUMN tag_text TEXT;
ALTER TABLE servers ADD COLUMN tag_emoji TEXT;
ALTER TABLE servers ADD COLUMN tag_description TEXT NOT NULL DEFAULT '';
-- The invite that whoever clicks the tag gets. It can have been revoked since.
ALTER TABLE servers ADD COLUMN tag_invite_id TEXT;
-- Whether tags of other servers are shown here.
ALTER TABLE servers ADD COLUMN foreign_tags INTEGER NOT NULL DEFAULT 1;

-- Which tag a member wears here, the way their app sent it.
CREATE TABLE member_tags (
  user_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT NOT NULL,
  text TEXT NOT NULL,
  emoji TEXT,
  address TEXT NOT NULL
);
