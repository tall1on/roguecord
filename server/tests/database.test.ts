import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { databaseUrl, initializeDatabase } from '../src/database';
import { DEFAULT_MEMBER_PERMISSIONS } from '../src/permissions';
import { sqlStore } from '../src/sql';

const migrationCount = readdirSync(join(__dirname, '..', 'prisma', 'migrations')).filter((name) => /^\d/.test(name)).length;

function fixture(t: TestContext, sql?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'roguecord db '));
  const file = join(dir, 'roguecord.db');
  const client = new PrismaClient({ datasourceUrl: `${databaseUrl(file)}?connection_limit=1` });
  t.after(async () => {
    await client.$disconnect();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  if (sql) {
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
  }
  return { client, file, start: () => initializeDatabase(file, client),
    backups: () => readdirSync(dir).filter(name => name.endsWith('.bak')).map(name => join(dir, name)) };
}

/** Makes a database as it was before the expressions migration. */
async function forgetExpressions(client: PrismaClient) {
  for (const sql of ['DROP TRIGGER message_stickers_forget_message', 'DROP TABLE message_stickers', 'DROP TABLE expressions',
    "DELETE FROM _prisma_migrations WHERE migration_name='0012_expressions'"]) await client.$executeRawUnsafe(sql);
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
  assert.equal((await client.$queryRaw<unknown[]>`SELECT * FROM _prisma_migrations WHERE finished_at IS NOT NULL`).length, migrationCount);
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

test('permissions keep what everybody could do, and later changes survive a restart', async t => {
  const { client, start } = fixture(t);
  await start();
  const mod = await client.server_roles.create({ data: { id: 'mod', server_id: (await client.servers.findFirstOrThrow()).id, key: 'custom', name: 'Mod', position: 1,
    permissions: '["moderate_members","manage_messages"]' } });
  // As it was before the migration.
  await client.$executeRaw`UPDATE server_roles SET permissions='[]' WHERE key='all_users'`;
  await client.$executeRaw`DROP TABLE channel_permission_overrides`;
  await client.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name='0004_permissions'`;
  // Later migrations add to these permissions.
  await forgetExpressions(client);
  await client.$disconnect();
  await start();
  const everyone = () => client.server_roles.findFirstOrThrow({ where: { key: 'all_users' } });
  // Rights that came later have migrations of their own.
  const later = ['create_polls', 'create_threads', 'send_messages_in_threads'];
  assert.deepEqual(JSON.parse((await everyone()).permissions).sort(), DEFAULT_MEMBER_PERMISSIONS.filter((key) => !later.includes(key)).sort());
  assert.deepEqual(JSON.parse((await client.server_roles.findUniqueOrThrow({ where: { id: mod.id } })).permissions),
    ['kick_members', 'ban_members', 'timeout_members', 'view_member_ips', 'manage_messages']);
  assert.equal(await client.channel_permission_overrides.count(), 0);

  await client.server_roles.update({ where: { id: (await everyone()).id }, data: { permissions: '["view_channel"]' } });
  await client.$disconnect();
  await start();
  assert.equal((await everyone()).permissions, '["view_channel"]');
});

test('everybody may use the soundboard of an existing server, and roles keep the rest', async t => {
  const { client, start } = fixture(t);
  await start();
  const { id: server_id } = await client.servers.findFirstOrThrow();
  await client.server_roles.create({ data: { id: 'mod', server_id, key: 'custom', name: 'Mod', position: 1, permissions: '["manage_messages"]' } });
  await client.$executeRaw`UPDATE server_roles SET permissions='["view_channel","speak"]' WHERE key='all_users'`;
  await forgetExpressions(client);
  await client.$disconnect();
  await start();
  const permissionsOf = async (where: object) => JSON.parse((await client.server_roles.findFirstOrThrow({ where })).permissions);
  assert.deepEqual(await permissionsOf({ key: 'all_users' }), ['view_channel', 'speak', 'use_soundboard']);
  assert.deepEqual(await permissionsOf({ id: 'mod' }), ['manage_messages']);
  assert.equal(await client.expressions.count(), 0);

  // An admin who takes it away does not get it back.
  await client.$executeRaw`UPDATE server_roles SET permissions='["view_channel"]' WHERE key='all_users'`;
  await client.$disconnect();
  await start();
  assert.deepEqual(await permissionsOf({ key: 'all_users' }), ['view_channel']);
});

test('moderation keeps bans of an existing server for good, and names as they are', async t => {
  const { client, start } = fixture(t);
  await start();
  await client.$executeRaw`INSERT INTO users (id, username, public_key) VALUES ('u', 'Old Name', 'k')`;
  await client.$executeRaw`INSERT INTO ban_rules (id, target_user_id, blacklist_identity, blacklist_ip, moderator_user_id, active) VALUES ('b', 'u', 1, 0, 'm', 1)`;
  // As it was before the migration.
  for (const table of ['member_timeouts', 'audit_log', 'complaints']) await client.$executeRawUnsafe(`DROP TABLE ${table}`);
  await client.$executeRaw`ALTER TABLE users DROP COLUMN nickname`;
  await client.$executeRaw`ALTER TABLE ban_rules DROP COLUMN expires_at`;
  await client.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name='0006_moderation'`;
  await client.$disconnect();
  await start();
  const user = await client.users.findUniqueOrThrow({ where: { id: 'u' } });
  assert.deepEqual([user.username, user.nickname], ['Old Name', null]);
  const ban = await client.ban_rules.findUniqueOrThrow({ where: { id: 'b' } });
  assert.deepEqual([ban.active, ban.expires_at], [1, null]);
  assert.deepEqual([await client.member_timeouts.count(), await client.audit_log.count(), await client.complaints.count()], [0, 0, 0]);
});

test('voice settings leave the channels of an existing server as they were', async t => {
  const { client, start } = fixture(t);
  await start();
  const before = await client.channels.findMany({ orderBy: { id: 'asc' } });
  // As it was before the migration. The access migration came later, and is there already.
  for (const sql of ['DROP TRIGGER voice_forget_channel', 'DROP TABLE voice_channel_passwords', 'DROP TABLE voice_restrictions', 'DROP TABLE voice_whisper_blocks',
    ...['user_limit', 'audio_bitrate', 'has_password', 'temporary_owner_id', 'afk_minutes'].map((name) => `ALTER TABLE channels DROP COLUMN ${name}`),
    "DELETE FROM _prisma_migrations WHERE migration_name='0009_voice'"]) await client.$executeRawUnsafe(sql);
  await client.$disconnect();
  await start();
  assert.deepEqual(await client.channels.findMany({ orderBy: { id: 'asc' } }), before);
  assert.deepEqual([before[0]!.user_limit, before[0]!.audio_bitrate, before[0]!.has_password], [0, null, 0]);
  const { id } = before.find(({ type }) => type === 'voice')!;
  await client.voice_channel_passwords.create({ data: { channel_id: id, hash: 'x' } });
  await client.$executeRaw`DELETE FROM channels WHERE id=${id}`;
  assert.equal(await client.voice_channel_passwords.count(), 0);
});

test('a server from before the join settings keeps its data and stays open', async t => {
  const { client, start } = fixture(t);
  await start();
  const server = await client.servers.findFirstOrThrow();
  await client.$executeRaw`INSERT INTO users (id, username, public_key) VALUES ('old', 'old member', 'old key')`;
  // As it was before the migration.
  for (const sql of ['DROP TRIGGER privilege_keys_forget_role', 'DROP TRIGGER notification_settings_forget_channel', 'DROP TRIGGER notification_settings_forget_user',
    'DROP TABLE invites', 'DROP TABLE privilege_keys', 'DROP TABLE notification_settings', 'ALTER TABLE servers DROP COLUMN join_mode', 'ALTER TABLE servers DROP COLUMN join_password', 'ALTER TABLE users DROP COLUMN must_rejoin',
    "DELETE FROM _prisma_migrations WHERE migration_name='0010_access'"]) await client.$executeRawUnsafe(sql);
  await client.$disconnect();
  await start();
  assert.deepEqual(await client.servers.findFirstOrThrow(), { ...server, join_mode: 'open', join_password: null });
  assert.equal((await client.users.findUniqueOrThrow({ where: { id: 'old' } })).username, 'old member');
  await client.$executeRaw`INSERT INTO notification_settings (user_id, muted_until) VALUES ('old', 0)`;
  await client.$executeRaw`DELETE FROM users WHERE id='old'`;
  assert.equal(await client.notification_settings.count(), 0);
});

test('webhooks and bots leave the messages of an existing server as they were, and searchable', async t => {
  const { client, start } = fixture(t);
  await start();
  const channel = await client.channels.findFirstOrThrow({ where: { type: 'text' } });
  await client.$executeRaw`INSERT INTO users (id, username, public_key) VALUES ('old', 'old member', 'old key')`;
  await client.$executeRaw`INSERT INTO messages (id, channel_id, user_id, content) VALUES ('m', ${channel.id}, 'old', 'platypus')`;
  const [message, before] = [await client.messages.findUniqueOrThrow({ where: { id: 'm' } }), await client.users.findUniqueOrThrow({ where: { id: 'old' } })];
  // As it was before the migration.
  for (const sql of ['DROP TRIGGER webhooks_forget_channel', 'DROP TRIGGER message_origins_forget_message', 'DROP TRIGGER message_embeds_forget_message',
    'DROP TRIGGER message_search_update', 'DROP TABLE bots', 'DROP TABLE bot_commands', 'DROP TABLE webhooks', 'DROP TABLE message_origins', 'DROP TABLE message_embeds', 'ALTER TABLE users DROP COLUMN is_bot',
    `CREATE TRIGGER message_search_update AFTER UPDATE OF content ON messages BEGIN
      UPDATE message_search SET content = NEW.content WHERE rowid = (SELECT id FROM message_search_entries WHERE message_id = NEW.id);
    END`,
    "DELETE FROM _prisma_migrations WHERE migration_name='0013_integrations'"]) await client.$executeRawUnsafe(sql);
  await client.$disconnect();
  await start();
  assert.deepEqual(await client.messages.findUniqueOrThrow({ where: { id: 'm' } }), message);
  assert.deepEqual(await client.users.findUniqueOrThrow({ where: { id: 'old' } }), before);
  const search = async (word: string) => (await client.$queryRaw<unknown[]>`SELECT rowid FROM message_search WHERE message_search MATCH ${word}`).length;
  assert.equal(await search('platypus'), 1);
  await client.$executeRaw`UPDATE messages SET content='wombat' WHERE id='m'`;
  await client.$executeRaw`INSERT INTO message_embeds (message_id, embeds, search_text) VALUES ('m', '[]', 'numbat')`;
  assert.deepEqual([await search('platypus'), await search('wombat'), await search('numbat')], [0, 1, 1]);
  await client.$executeRaw`DELETE FROM messages WHERE id='m'`;
  assert.deepEqual([await search('wombat'), await search('numbat')], [0, 0]);
});
