-- Whether AI assistants can read, without the token of a bot, what a new member without roles sees. Only an admin turns that on.
ALTER TABLE servers ADD COLUMN open_mcp INTEGER NOT NULL DEFAULT 0;
