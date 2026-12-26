import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { databaseUrl, initializeDatabase } from '../src/database';
import { DEFAULT_MEMBER_PERMISSIONS } from '../src/permissions';

test('an existing server gets threads, and nobody can write where they could not before', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'roguecord threads '));
  const file = join(directory, 'roguecord.db');
  const client = new PrismaClient({ datasourceUrl: `${databaseUrl(file)}?connection_limit=1` });
  t.after(async () => {
    await client.$disconnect();
    rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  await initializeDatabase(file, client);
  const everyone = await client.server_roles.findFirstOrThrow({ where: { key: 'all_users' } });
  assert.deepEqual(JSON.parse(everyone.permissions).sort(), [...DEFAULT_MEMBER_PERMISSIONS].sort(), 'a new server has the rights from the start');

  // As it was before the migration.
  for (const sql of [
    ...['threads_count_message', 'threads_uncount_message', 'threads_forget_channel', 'threads_forget_tag', 'threads_forget_user'].map((name) => `DROP TRIGGER ${name}`),
    ...['threads', 'thread_followers', 'thread_tags', 'forum_tags'].map((name) => `DROP TABLE ${name}`),
    'DROP INDEX idx_channels_listed', 'ALTER TABLE channels DROP COLUMN tag_required',
    "DELETE FROM _prisma_migrations WHERE migration_name = '0011_threads'",
    `UPDATE server_roles SET permissions = '["view_channel","send_messages","send_rss_messages"]' WHERE key = 'all_users'`,
    `INSERT INTO server_roles (id, server_id, key, name, permissions, position) SELECT 'quiet', id, 'quiet', 'Quiet', '["view_channel"]', 1 FROM servers`,
    "INSERT INTO categories (id, name) VALUES ('cat', 'News')",
    "INSERT INTO channels (id, category_id, name, type, position, topic, slowmode_seconds, user_limit) VALUES ('news', 'cat', 'news', 'text', 3, 'Read only', 5, 0)",
    "INSERT INTO messages (id, channel_id, user_id, content) VALUES ('m', 'news', 'u', 'hello')",
    `INSERT INTO channel_permission_overrides (target_type, target_id, subject_type, subject_id, allow, deny) VALUES
      ('channel', 'news', 'role', 'all', '["embed_links"]', '["send_messages","add_reactions"]'), ('category', 'cat', 'member', 'editor', '["send_messages"]', '[]')`
  ]) await client.$executeRawUnsafe(sql);
  const before = await client.$queryRaw<Record<string, unknown>[]>`SELECT * FROM channels ORDER BY id`;
  await client.$disconnect();
  await initializeDatabase(file, client);

  assert.deepEqual((await client.$queryRaw<Record<string, unknown>[]>`SELECT * FROM channels ORDER BY id`).map(({ tag_required, ...row }) => [Number(tag_required), row]), before.map((row) => [0, row]));
  const roles = new Map((await client.server_roles.findMany()).map(({ key, permissions }) => [key, JSON.parse(permissions)]));
  assert.deepEqual(roles.get('all_users'), ['view_channel', 'send_messages', 'create_threads', 'send_messages_in_threads', 'send_rss_messages']);
  assert.deepEqual(roles.get('quiet'), ['view_channel']);
  const overrides = await client.channel_permission_overrides.findMany({ orderBy: { target_type: 'desc' } });
  assert.deepEqual(overrides.map(({ allow, deny }) => [JSON.parse(allow), JSON.parse(deny)]), [
    [['embed_links'], ['send_messages', 'create_threads', 'send_messages_in_threads', 'add_reactions']],
    [['send_messages', 'create_threads', 'send_messages_in_threads'], []]
  ]);

  assert.deepEqual(await client.$queryRaw`PRAGMA integrity_check`, [{ integrity_check: 'ok' }]);
  await client.$executeRaw`INSERT INTO channels (id, name, type) VALUES ('f', 'Forum', 'forum'), ('t', 'Thread', 'thread')`;
  await assert.rejects(client.$executeRaw`INSERT INTO channels (id, name, type) VALUES ('x', 'x', 'nonsense')`);
  await client.$executeRaw`INSERT INTO threads (channel_id, parent_id, creator_id, created_at, last_activity_at) VALUES ('t', 'f', 'u', 1, 1)`;
  await client.$executeRaw`INSERT INTO messages (id, channel_id, user_id, content) VALUES ('m2', 't', 'u', 'hi')`;
  const counted = await client.threads.findUniqueOrThrow({ where: { channel_id: 't' } });
  assert.equal(counted.message_count, 1);
  assert.ok(Math.abs(Date.now() - Number(counted.last_activity_at)) < 60_000);
  await client.$executeRaw`INSERT INTO notification_settings (user_id, channel_id, muted_until) VALUES ('u', 't', 0)`;
  await client.$executeRaw`INSERT INTO voice_channel_passwords (channel_id, hash) VALUES ('t', 'x')`;
  await client.$executeRaw`DELETE FROM channels WHERE id = 't'`;
  assert.deepEqual([await client.threads.count(), await client.notification_settings.count(), await client.voice_channel_passwords.count()], [0, 0, 0], 'the triggers of older migrations are still there');
});
