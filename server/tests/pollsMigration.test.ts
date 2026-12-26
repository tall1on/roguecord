import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { databaseUrl, initializeDatabase } from '../src/database';

test('a server from before polls and events keeps its messages and the rights it chose', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'roguecord polls '));
  const file = join(dir, 'roguecord.db');
  const client = new PrismaClient({ datasourceUrl: `${databaseUrl(file)}?connection_limit=1` });
  t.after(async () => {
    await client.$disconnect();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const start = () => initializeDatabase(file, client);
  await start();
  const channel = await client.channels.findFirstOrThrow({ where: { type: 'text' } });
  const role = await client.server_roles.findFirstOrThrow({ where: { key: 'all_users' } });
  assert.ok(JSON.parse(role.permissions).includes('create_polls'), 'new servers have it as well');

  // As it was before the migration, on a server whose members may only read and react.
  for (const sql of ['DROP TRIGGER polls_forget_message', 'DROP TRIGGER events_forget_channel', 'DROP TRIGGER polls_events_forget_user',
    ...['polls', 'poll_votes', 'events', 'event_interests'].map((name) => `DROP TABLE ${name}`),
    "DELETE FROM _prisma_migrations WHERE migration_name = '0015_polls_events'"]) await client.$executeRawUnsafe(sql);
  await client.server_roles.update({ where: { id: role.id }, data: { permissions: '["view_channel","add_reactions"]' } });
  await client.$executeRaw`INSERT INTO users (id, username, public_key) VALUES ('u', 'Old', 'k')`;
  await client.$executeRaw`INSERT INTO messages (id, channel_id, user_id, content) VALUES ('m', ${channel.id}, 'u', 'hello')`;
  const custom = await client.server_roles.create({ data: { id: 'mod', server_id: role.server_id, key: 'custom', name: 'Mod', position: 1, permissions: '["manage_messages"]' } });
  await client.$disconnect();
  await start();

  const permissions = async (id: string) => (await client.server_roles.findUniqueOrThrow({ where: { id } })).permissions;
  assert.deepEqual([await permissions(role.id), await permissions(custom.id)], ['["view_channel","add_reactions","create_polls"]', '["manage_messages"]']);
  assert.equal((await client.messages.findUniqueOrThrow({ where: { id: 'm' } })).content, 'hello');

  await client.polls.create({ data: { message_id: 'm', question: 'q', answers: '[]' } });
  await client.poll_votes.create({ data: { message_id: 'm', user_id: 'u', answer: 1 } });
  const event = { creator_id: 'u', name: 'e', first_starts_at: 1, starts_at: 1, time_zone: 'UTC', created_at: 1 };
  await client.events.createMany({ data: [{ ...event, id: 'here', channel_id: channel.id }, { ...event, id: 'elsewhere', location: 'x' }] });
  await client.event_interests.createMany({ data: [{ event_id: 'here', user_id: 'u' }, { event_id: 'elsewhere', user_id: 'u' }] });
  await client.$executeRaw`DELETE FROM messages WHERE id = 'm'`;
  await client.$executeRaw`DELETE FROM channels WHERE id = ${channel.id}`;
  assert.deepEqual([await client.polls.count(), await client.poll_votes.count()], [0, 0]);
  assert.deepEqual((await client.events.findMany({ orderBy: { id: 'asc' } })).map(({ id, status }) => [id, status]), [['elsewhere', 'planned'], ['here', 'cancelled']]);
  await client.$executeRaw`DELETE FROM events WHERE id = 'here'`;
  assert.equal(await client.event_interests.count(), 1);
  await client.$executeRaw`DELETE FROM users WHERE id = 'u'`;
  assert.equal(await client.event_interests.count(), 0);

  // What an admin changes later stays.
  await client.server_roles.update({ where: { id: role.id }, data: { permissions: '["view_channel"]' } });
  await client.$disconnect();
  await start();
  assert.equal(await permissions(role.id), '["view_channel"]');
});
