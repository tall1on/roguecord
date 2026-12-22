import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { databaseUrl, initializeDatabase } from '../src/database';
import { sqlStore } from '../src/sql';

function fixture(t: TestContext, sql?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'roguecord db '));
  const file = join(dir, 'roguecord.db');
  const client = new PrismaClient({ datasourceUrl: `${databaseUrl(file)}?connection_limit=1` });
  t.after(async () => {
    await client.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });
  if (sql) {
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
  }
  return { client, file, start: () => initializeDatabase(file, client),
    backups: () => readdirSync(dir).filter(name => name.endsWith('.bak')).map(name => join(dir, name)) };
}

test('fresh deployment creates defaults, then restarts without duplicating them', async t => {
  const { client, start, backups } = fixture(t);
  await start();
  const server = await client.servers.findFirstOrThrow();
  assert.equal((await client.channels.findFirstOrThrow({ where: { type: 'text' } })).id, server.welcome_channel_id);
  await client.$disconnect();
  await start();
  assert.equal(await client.servers.count(), 1);
  assert.equal(await client.channels.count(), 2);
  assert.equal(await client.server_roles.count(), 2);
  assert.deepEqual(backups(), []);
});

test('legacy migration preserves identities, channel history, timestamps and cross-table triggers', async t => {
  const { client, start, backups } = fixture(t, `
    CREATE TABLE servers(id TEXT PRIMARY KEY, name TEXT);
    INSERT INTO servers VALUES ('s','My guild');
    CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT, public_key TEXT UNIQUE, role TEXT);
    INSERT INTO users VALUES ('u','Alice','legacy-key','admin');
    CREATE TABLE channels(id TEXT PRIMARY KEY, name TEXT, type TEXT CHECK(type IN ('text','voice')));
    INSERT INTO channels VALUES ('c','lounge','text');
    CREATE TABLE messages(id TEXT PRIMARY KEY, channel_id TEXT, user_id TEXT, content TEXT, created_at DATETIME);
    INSERT INTO messages VALUES ('m','c','u','hello','2024-06-07 12:34:56');
    CREATE TABLE dm_members(uid TEXT PRIMARY KEY, fingerprint TEXT UNIQUE, kem TEXT, proof TEXT);
    CREATE TABLE dm_prekeys(owner TEXT PRIMARY KEY, device TEXT, batch TEXT, signature TEXT);
    CREATE TRIGGER dm_forget_device AFTER DELETE ON dm_members BEGIN DELETE FROM dm_prekeys WHERE owner=OLD.fingerprint; END;
    INSERT INTO dm_members VALUES ('u','fingerprint','kem','proof');
    INSERT INTO dm_prekeys VALUES ('fingerprint','device','batch','signature');
    CREATE TABLE dm_queue(sender TEXT, recipient TEXT, id TEXT, body TEXT, expires BIGINT, PRIMARY KEY(sender,recipient,id));
    INSERT INTO dm_queue VALUES ('peer','fingerprint','packet','sealed',1);
  `);
  await start();
  await client.$disconnect();
  await start();
  assert.equal(backups().length, 1);
  const backup = new DatabaseSync(backups()[0], { readOnly: true });
  try { assert.equal(backup.prepare('SELECT * FROM servers').get()?.name, 'My guild'); }
  finally { backup.close(); }
  assert.equal((await client.servers.findFirstOrThrow()).title, 'My guild');
  assert.equal(await client.user_server_roles.count(), 2);
  assert.equal((await client.channel_read_states.findFirstOrThrow()).last_read_message_id, 'm');
  assert.deepEqual(await sqlStore(client).get('SELECT content, created_at FROM messages'),
    { content: 'hello', created_at: '2024-06-07 12:34:56' });
  assert.deepEqual(await client.dm_queue.findMany(), [
    { sender: 'peer', recipient: 'fingerprint', id: 'packet', body: 'sealed', device: 'device' }
  ]);
  const { seen } = await client.dm_prekeys.findFirstOrThrow();
  assert.ok(Math.abs(Date.now() - Number(seen)) < 60_000, 'existing devices start their 30 days now');
  await client.dm_members.delete({ where: { uid: 'u' } });
  assert.equal(await client.dm_prekeys.count(), 0);
  assert.deepEqual(await client.$queryRaw`PRAGMA foreign_key_check`, []);
  assert.equal((await client.$queryRaw<unknown[]>`SELECT * FROM _prisma_migrations WHERE finished_at IS NOT NULL`).length, 3);
});

test('invalid legacy data rejects startup and rolls back the complete import', async t => {
  const { file, start, backups } = fixture(t, `CREATE TABLE channels(id TEXT PRIMARY KEY, name TEXT, type TEXT);
    INSERT INTO channels VALUES ('legacy','Example','unsupported')`);
  await assert.rejects(start(), /CHECK constraint failed/);
  assert.equal(backups().length, 1);
  const original = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(original.prepare('SELECT type FROM channels').get()?.type, 'unsupported');
    assert.deepEqual(original.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name), ['channels']);
  } finally { original.close(); }
});
