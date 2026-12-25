import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { databaseUrl, initializeDatabase } from '../src/database';
import { MAX_MESSAGE_LENGTH } from '../src/messageText';
import type { ServerPermission } from '../src/permissions';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let everyone: string;
type Member = Awaited<ReturnType<TestServer['member']>>;
before(async () => {
  s = await startServer();
  everyone = (await s.models.getServerRoles(s.serverId)).find(({ key }) => key === 'all_users')!.id;
});

const deny = (channelId: string, subject: string, permissions: ServerPermission[], type: 'role' | 'member' = 'role') =>
  s.models.setPermissionOverride({ target_type: 'channel', target_id: channelId, subject_type: type, subject_id: subject, allow: [], deny: permissions });
const allow = (channelId: string, subject: string, permissions: ServerPermission[]) =>
  s.models.setPermissionOverride({ target_type: 'channel', target_id: channelId, subject_type: 'member', subject_id: subject, allow: permissions, deny: [] });
async function say(c: Member, channelId: string, content: unknown) {
  c.clear();
  await c.send('send_message', { channel_id: channelId, content });
  return c.last('new_message')?.message;
}
async function unread(c: Member, channelId: string): Promise<string[]> {
  await c.send('get_channels', {});
  return c.last('channels_list').unreadStates.find((state: { channel_id: string }) => state.channel_id === channelId)?.mention_message_ids;
}

test('members are mentioned by id, live and in history, and count as unread until the channel is read', async () => {
  const [anna, ben, carl] = [await s.member('Anna'), await s.member('Ben'), await s.member('Carl')];
  const { id } = await s.channel();
  const message = await say(anna, id, `hi <@${ben.id}> and <@${ben.id}>, not <@nobody> or \`<@${carl.id}>\``);
  assert.deepEqual(message.mentions, { users: [ben.id], roles: [], everyone: false });
  assert.deepEqual(ben.last('new_message').message.mentions, message.mentions);
  assert.deepEqual(await unread(ben, id), [message.id]);
  assert.deepEqual(await unread(carl, id), []);
  assert.deepEqual(await unread(anna, id), []);

  await carl.send('get_messages', { channel_id: id });
  assert.deepEqual(carl.last('messages_list').messages[0].mentions, message.mentions);

  const second = await say(anna, id, `<@${ben.id}>`);
  assert.deepEqual(await unread(ben, id), [message.id, second.id]);
  await ben.send('mark_channel_read', { channel_id: id, last_read_message_id: message.id, last_read_message_created_at: message.created_at });
  assert.deepEqual(await unread(ben, id), [second.id]);
  await ben.send('mark_channel_read', { channel_id: id, last_read_message_id: second.id, last_read_message_created_at: second.created_at });
  assert.deepEqual(await unread(ben, id), []);

  const own = await say(anna, id, `<@${anna.id}>`);
  assert.deepEqual(own.mentions.users, [anna.id]);
  assert.deepEqual(await unread(anna, id), []);
  assert.deepEqual((await say(anna, id, 'nobody')).mentions, { users: [], roles: [], everyone: false });
  for (const c of [anna, ben, carl]) c.leave();
});

test('everyone, here and roles need the permission, unless the role is open to all', async () => {
  const [writer, member, away] = [await s.member('Writer'), await s.member('Member'), await s.member('Away')];
  const { id } = await s.channel();
  const role = await s.models.createServerRole({ serverId: s.serverId, name: 'Crew', color: null, permissions: [] });
  await s.models.setUserServerRoles(s.serverId, member.id, [role.id]);
  away.leave();
  const nothing = { users: [], roles: [], everyone: false };

  assert.deepEqual((await say(writer, id, `@everyone @here <@&${role.id}> <@&${everyone}>`)).mentions, nothing);
  assert.deepEqual(await unread(member, id), []);

  await s.models.setRoleMentionable(role.id, true);
  const open = await say(writer, id, `<@&${role.id}>`);
  assert.deepEqual(open.mentions, { users: [], roles: [role.id], everyone: false });
  assert.deepEqual(await unread(member, id), [open.id]);
  assert.deepEqual((await s.models.getUnreadMentions(away.id)).get(id), undefined);
  await s.models.setRoleMentionable(role.id, false);

  await allow(id, writer.id, ['mention_everyone']);
  assert.deepEqual((await say(writer, id, `<@&${role.id}> <@&${everyone}>`)).mentions.roles, [role.id]);
  const here = await say(writer, id, 'look @here');
  assert.equal(here.mentions.everyone, true);
  assert.equal((await unread(member, id)).at(-1), here.id);
  assert.deepEqual((await s.models.getUnreadMentions(away.id)).get(id), undefined, 'only connected members are here');
  const all = await say(writer, id, 'listen @everyone');
  assert.equal(all.mentions.everyone, true);
  assert.deepEqual((await s.models.getUnreadMentions(away.id)).get(id), [all.id]);
  assert.deepEqual((await say(writer, id, '\\@everyone `@here` mail@everyone @everyones')).mentions, nothing);
  writer.leave(); member.leave();
});

test('nobody is mentioned in a channel they cannot see', async () => {
  const [writer, outsider, insider] = [await s.member('Writer 2'), await s.member('Outsider'), await s.member('Insider')];
  const { id } = await s.channel();
  await deny(id, outsider.id, ['view_channel'], 'member');
  await allow(id, writer.id, ['mention_everyone']);
  const role = await s.models.createServerRole({ serverId: s.serverId, name: 'Both', color: null, permissions: [] });
  for (const { id: user } of [outsider, insider]) await s.models.setUserServerRoles(s.serverId, user, [role.id]);
  outsider.clear();
  const { mentions, id: messageId } = await say(writer, id, `<@${outsider.id}> <@${insider.id}> <@&${role.id}> @everyone`);
  assert.deepEqual(mentions, { users: [insider.id], roles: [role.id], everyone: true });
  assert.equal(outsider.last('new_message'), undefined);
  assert.equal(await unread(outsider, id), undefined);
  assert.equal((await s.models.getUnreadMentions(outsider.id)).size, 0);
  assert.deepEqual(await unread(insider, id), [messageId]);
  for (const c of [writer, outsider, insider]) c.leave();
});

test('an edit changes what is shown without notifying again, and deleting removes everything', async () => {
  const { updateMentions } = require('../src/messages/mentions') as typeof import('../src/messages/mentions');
  const [writer, first, second] = [await s.member('Editor'), await s.member('First'), await s.member('Second')];
  const { id } = await s.channel();
  const message = await say(writer, id, `<@${first.id}>`);
  assert.deepEqual((await updateMentions({ ...message, content: `<@${first.id}> <@${second.id}>` })).users.sort(), [first.id, second.id].sort());
  assert.deepEqual(await unread(first, id), [message.id]);
  assert.deepEqual(await unread(second, id), []);
  await updateMentions({ ...message, content: 'never mind' });
  assert.deepEqual(await unread(first, id), []);
  assert.deepEqual((await s.models.getMessageById(message.id))!.mentions, { users: [], roles: [], everyone: false });

  const other = await say(writer, id, `<@${first.id}>`);
  await writer.send('delete_message', { channel_id: id, message_id: other.id });
  assert.deepEqual(await unread(first, id), []);
  const count = async (table: string) => (await s.database.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE message_id = ?`, [other.id]))!.n;
  assert.deepEqual([await count('message_mentions'), await count('mention_recipients')], [0, 0]);
  for (const c of [writer, first, second]) c.leave();
});

test('long and nonsensical texts are refused, but long messages from before stay', async () => {
  const user = await s.member('Novelist');
  const { id } = await s.channel();
  assert.equal(await say(user, id, 'x'.repeat(MAX_MESSAGE_LENGTH + 1)), undefined);
  assert.match(user.last('error').message, /at most 4000 characters, this one has 4001/);
  assert.equal((await say(user, id, 'x'.repeat(MAX_MESSAGE_LENGTH))).content.length, MAX_MESSAGE_LENGTH);
  assert.equal(await say(user, id, { toString: 'x' }), undefined);
  const upload = await s.upload(user, id, 'a.txt', 'one');
  await user.send('complete_file_upload', { upload_id: upload, content: 'x'.repeat(MAX_MESSAGE_LENGTH + 1) });
  assert.match(user.last('error').message, /at most 4000/);
  await s.models.createMessage(id, user.id, 'y'.repeat(20_000));
  await user.send('get_messages', { channel_id: id });
  assert.equal(user.last('messages_list').messages.at(-1).content.length, 20_000);
  assert.equal(user.last('messages_list').messages.length, 2);
  user.leave();
});

test('only links that are shown as links get a preview', async () => {
  const user = await s.member('Linker');
  const { id } = await s.channel();
  const { embeds } = await say(user, id, 'https://a.example/x_y, <https://b.example> `https://c.example` ||https://d.example|| [text](https://e.example)');
  assert.deepEqual(embeds.map(({ url }: { url: string }) => url), ['https://a.example/x_y', 'https://e.example/']);
  user.leave();
});

test('who may open a role for mentions follows the hierarchy', async () => {
  const [manager, member] = [await s.member('Manager'), await s.member('Nobody')];
  const lower = await s.models.createServerRole({ serverId: s.serverId, name: 'Lower', color: null, permissions: [] });
  await s.grant(manager.id, ['manage_roles']);
  const higher = await s.models.createServerRole({ serverId: s.serverId, name: 'Higher', color: null, permissions: [] });
  const set = async (c: Member, role_id: unknown, mentionable: unknown) => {
    c.clear();
    await c.send('set_role_mentionable', { role_id, mentionable });
    return c.last('error')?.message;
  };
  assert.match(await set(member, lower.id, true), /Insufficient/);
  assert.match(await set(manager, higher.id, true), /below your highest/);
  assert.match(await set(manager, everyone, true), /not found/);
  assert.match(await set(manager, lower.id, 'yes'), /Invalid/);
  assert.match(await set(manager, { a: 1 }, true), /Invalid/);
  member.clear();
  assert.equal(await set(manager, lower.id, true), undefined);
  assert.equal(member.last('server_roles_updated').roles.find((role: { id: string }) => role.id === lower.id).mentionable, true);
  // Editing the role in the settings keeps it.
  await s.models.updateServerRole({ serverId: s.serverId, roleId: lower.id, name: 'Renamed', color: null });
  assert.equal((await s.models.getServerRoleById(s.serverId, lower.id))!.mentionable, true);
  manager.leave(); member.leave();
});

test('an existing database keeps its messages and roles, and mentions nobody afterwards', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'roguecord-mentions-'));
  const file = join(directory, 'roguecord.db');
  const client = new PrismaClient({ datasourceUrl: `${databaseUrl(file)}?connection_limit=1` });
  t.after(async () => {
    await client.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  });
  await initializeDatabase(file, client);
  await client.$disconnect();
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  // As it was before the migration.
  db.exec(`DROP TRIGGER message_mentions_cleanup; DROP TABLE message_mentions; DROP TABLE mention_recipients;
    ALTER TABLE server_roles DROP COLUMN mentionable; DELETE FROM _prisma_migrations WHERE migration_name = '0008_mentions';
    INSERT INTO users (id, username, public_key) VALUES ('u', 'Old', 'key');
    INSERT INTO messages (id, channel_id, user_id, content) SELECT 'old', id, 'u', 'hello @everyone' FROM channels WHERE type = 'text';`);
  db.close();
  await initializeDatabase(file, client);
  assert.equal((await client.messages.findFirstOrThrow({ where: { id: 'old' } })).content, 'hello @everyone');
  assert.deepEqual([await client.message_mentions.count(), await client.mention_recipients.count()], [0, 0]);
  assert.ok((await client.server_roles.findMany()).every(({ mentionable }) => mentionable === 0));
  await client.message_mentions.create({ data: { message_id: 'old', kind: 'everyone' } });
  await client.messages.delete({ where: { id: 'old' } });
  assert.equal(await client.message_mentions.count(), 0);
});
