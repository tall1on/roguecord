import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyId } from './authKeys';
import { extractNormalizedUrlFromMessageContent } from './rssDedup';
import { serializeServerRolePermissions } from './permissions';

export const baseline = '0001_baseline';
export const prismaDir = join(__dirname, '..', 'prisma');
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

function columns(db: DatabaseSync, table: string) {
  return db.prepare(`PRAGMA table_info(${quote(table)})`).all() as Array<{
    name: string; type: string; notnull: number; dflt_value: string | null; pk: number;
  }>;
}

// SQLite cannot ADD COLUMN with CURRENT_TIMESTAMP on nonempty tables, or
// widen a CHECK in place. Copy only tables that need changing, inside one transaction.
function upgradeTable(db: DatabaseSync, schema: DatabaseSync, table: string, ddl: string) {
  const old = columns(db, table);
  if (!old.length) return db.exec(ddl);
  const expected = columns(schema, table);
  const names = new Set(old.map(c => c.name));
  const original = String(db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(table)?.sql);
  const outdated = expected.some(c => !old.some(o => o.name === c.name && o.type.toUpperCase() === c.type &&
    o.notnull === c.notnull && o.pk === c.pk)) ||
    (table === 'channels' && (!original.includes("'drive'") || !original.includes("'folder'"))) ||
    (table === 'servers' && names.has('s3_api_key'));
  if (!outdated) return;

  const objects = db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name=? AND type IN ('trigger','index') AND sql IS NOT NULL`).all(table);
  const temp = quote(`_upgrade_${table}`);
  db.exec(ddl.replace(`CREATE TABLE ${table} `, `CREATE TABLE ${temp} `));
  const target: string[] = [];
  const source: string[] = [];
  for (const column of expected) {
    const name = quote(column.name);
    if (table === 'servers' && column.name === 'title') {
      source.push(names.has('title') ? `COALESCE(NULLIF(title,''),name)` : 'name');
    } else if (names.has(column.name)) {
      source.push(column.notnull && column.dflt_value !== null ? `COALESCE(${name},${column.dflt_value})` : name);
    } else continue;
    target.push(name);
  }
  for (const column of old) {
    if (expected.some(c => c.name === column.name) || (table === 'servers' && column.name === 's3_api_key')) continue;
    const name = quote(column.name);
    db.exec(`ALTER TABLE ${temp} ADD COLUMN ${name} ${quote(column.type)}`);
    target.push(name);
    source.push(name);
  }
  if (!target.length) throw new Error(`Unrecognized legacy table: ${table}`);
  db.exec(`INSERT INTO ${temp} (${target}) SELECT ${source} FROM ${quote(table)};
    DROP TABLE ${quote(table)}; ALTER TABLE ${temp} RENAME TO ${quote(table)}`);
  for (const object of objects) db.exec(String(object.sql));
}

function backfill(db: DatabaseSync) {
  const setKey = db.prepare('UPDATE users SET public_key_id=? WHERE id=?');
  for (const user of db.prepare("SELECT id, public_key FROM users WHERE public_key_id IS NULL OR public_key_id='' ").all()) {
    setKey.run(keyId(String(user.public_key)), user.id);
  }
  const setPermissions = db.prepare('UPDATE server_roles SET permissions=? WHERE id=?');
  for (const role of db.prepare('SELECT id,key,permissions FROM server_roles').all()) {
    setPermissions.run(serializeServerRolePermissions(role.key, role.permissions, { fallbackToLegacy: true }), role.id);
  }
  const setFingerprint = db.prepare(`UPDATE rss_channel_items SET content_fingerprint=? WHERE rowid=?
    AND NOT EXISTS (SELECT 1 FROM rss_channel_items WHERE channel_id=? AND content_fingerprint=?)`);
  for (const item of db.prepare(`SELECT r.rowid, r.channel_id, m.content FROM rss_channel_items r
    JOIN messages m ON m.id=r.message_id WHERE r.content_fingerprint IS NULL`).all()) {
    const url = extractNormalizedUrlFromMessageContent(String(item.content));
    if (url) setFingerprint.run(`url:${url}`, item.rowid, item.channel_id, `url:${url}`);
  }
  db.exec(`INSERT OR IGNORE INTO channel_read_states
    (user_id,channel_id,last_read_message_id,last_read_message_created_at)
    SELECT u.id,c.id,m.id,m.created_at FROM users u CROSS JOIN channels c
    LEFT JOIN messages m ON m.id=(SELECT id FROM messages WHERE channel_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1)`);
}

export function importLegacy(db: DatabaseSync) {
  const schema = new DatabaseSync(':memory:');
  try {
    schema.exec(readFileSync(join(prismaDir, 'migrations', baseline, 'migration.sql'), 'utf8'));
    // During a rebuild other tables' triggers can reference the temporarily absent table.
    db.exec('PRAGMA legacy_alter_table=ON; BEGIN IMMEDIATE');
    try {
      for (const row of schema.prepare("SELECT name,sql FROM sqlite_master WHERE type='table'").all()) {
        upgradeTable(db, schema, String(row.name), String(row.sql));
      }
      backfill(db);
      for (const row of schema.prepare("SELECT name,sql FROM sqlite_master WHERE type IN ('index','trigger') AND sql IS NOT NULL").all()) {
        if (!db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(row.name)) db.exec(String(row.sql));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    schema.close();
    db.exec('PRAGMA legacy_alter_table=OFF');
  }
}
