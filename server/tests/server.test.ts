import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import type { Room } from '../src/mediasoup';
import type { ClientConnection } from '../src/ws/connectionManager';

const directory = mkdtempSync(join(tmpdir(), 'roguecord-server-'));
let database: typeof import('../src/db');
let models: typeof import('../src/models');
let handlers: typeof import('../src/ws/handlers');
let rooms: Map<string, Room>;
let connectionManager: typeof import('../src/ws/connectionManager').connectionManager;
let clientAddress: typeof import('../src/clientAddress').clientAddress;
let serverId = '';

before(async () => {
  process.env.ROGUECORD_DATA_DIR = directory;
  database = require('../src/db');
  await database.databaseReady();
  models = require('../src/models');
  handlers = require('../src/ws/handlers');
  ({ rooms } = require('../src/mediasoup'));
  ({ connectionManager } = require('../src/ws/connectionManager'));
  process.env.TRUSTED_PROXIES = '10.0.0.0/8, fd00::/8, nonsense';
  ({ clientAddress } = require('../src/clientAddress'));
  serverId = (await models.getServer())!.id;
});
after(async () => {
  await database.prisma.$disconnect();
  rmSync(directory, { recursive: true, force: true });
});

function connect(ip = '192.0.2.1') {
  const messages: any[] = [];
  const client = connectionManager.addClient({
    readyState: 1, send: (text: string) => messages.push(JSON.parse(text)), close() { this.readyState = 3; }
  } as any, ip) as ClientConnection;
  return {
    client, messages,
    send: (type: string, payload: unknown) => handlers.handleMessage(client, JSON.stringify({ type, payload })),
    last: (type: string) => messages.filter(message => message.type === type).at(-1)?.payload,
    leave: () => handlers.handleClientDisconnect(client)
  };
}
/** Signs in, which creates the account. */
async function member(name: string, ip?: string, pair = ml_dsa87.keygen()) {
  const key = 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64');
  const c = connect(ip);
  await c.send('auth:request', { username: name, publicKey: key });
  const { challenge, serverId: id } = c.messages.at(-1).payload;
  const text = JSON.stringify(['roguecord:auth:v2', 'chat.example', id, challenge, key]);
  await c.send('auth:response', { host: 'chat.example', signature: Buffer.from(ml_dsa87.sign(Buffer.from(text), pair.secretKey)).toString('hex') });
  assert.ok(c.last('authenticated'), JSON.stringify(c.messages.at(-1)));
  return { ...c, id: c.client.userId!, pair };
}
const grant = async (userId: string, permissions: string[]) => {
  const role = await models.createServerRole({ serverId, name: permissions.join(), color: null, permissions });
  await models.setUserServerRoles(serverId, userId, [role.id]);
};
const channel = (type: 'text' | 'voice' | 'folder' = 'text') => models.createChannel(null, `c-${crypto.randomUUID()}`, type);

async function upload(c: ReturnType<typeof connect>, channelId: string, name: string, text: string, kind = 'message_attachment') {
  await c.send('begin_file_upload', { kind, channel_id: channelId, file_name: name, size_bytes: text.length });
  const id = c.last('file_upload_ready').upload_id as string;
  await c.send('upload_file_chunk', { upload_id: id, offset: 0, data_base64: Buffer.from(text).toString('base64') });
  return id;
}

test('IP addresses reach moderators only', async () => {
  const pair = ml_dsa87.keygen();
  const first = await member('Mod', '198.51.100.7', pair);
  assert.deepEqual(first.last('member_list').memberIps, {});
  assert.ok(!JSON.stringify(first.messages).includes('198.51.100.7'));
  await grant(first.id, ['moderate_members']);
  first.leave();
  const again = await member('Mod', '198.51.100.7', pair);
  assert.equal(again.last('member_list').memberIps[again.id], '198.51.100.7');
  assert.ok(!('last_ip' in again.last('member_list').members[0]));
  again.leave();
});

test('members cannot create servers', async () => {
  const user = await member('Plain');
  const before = await database.db.all('SELECT id FROM servers');
  for (const type of ['CREATE_SERVER', 'JOIN_SERVER']) await user.send(type, { name: 'Mine', serverId });
  assert.deepEqual(await database.db.all('SELECT id FROM servers'), before);
  user.leave();
});

test('the client address comes from trusted proxies only', () => {
  const from = (remoteAddress: string, forwarded?: string) =>
    clientAddress({ socket: { remoteAddress }, headers: { 'x-forwarded-for': forwarded } } as any);
  assert.equal(from('::ffff:10.1.2.3', '1.1.1.1, 203.0.113.9'), '203.0.113.9');
  assert.equal(from('fd00::1', '2001:db8::5'), '2001:db8::5');
  assert.equal(from('203.0.113.50', '1.1.1.1'), '203.0.113.50');
  assert.equal(from('10.1.2.3', 'garbage'), '10.1.2.3');
  assert.equal(from('10.1.2.3'), '10.1.2.3');
});

test('messages of the same second keep their order in pages and unread marks', async () => {
  const [author, reader] = [await member('Author'), await member('Reader')];
  const { id } = await channel();
  const sent: string[] = [];
  for (let i = 0; i < 60; i++) sent.push((await models.createMessage(id, author.id, String(i))).id);
  await database.db.run("UPDATE messages SET created_at='2026-01-01 00:00:00' WHERE channel_id=?", [id]);
  const read: string[] = [];
  let page = await models.getChannelMessages(id);
  for (;;) {
    read.unshift(...page.messages.map(message => message.id));
    if (read.length >= sent.length || !page.messages.length) break;
    page = await models.getChannelMessages(id, 25, { id: page.messages[0].id, createdAt: page.messages[0].created_at });
  }
  assert.deepEqual(read, sent);
  const unread = async () => (await models.getChannelUnreadStatesForUser(reader.id)).find(state => state.channel_id === id)!;
  assert.equal((await unread()).latest_message_id, sent.at(-1));
  assert.equal((await unread()).unread, 0);
  sent.push((await models.createMessage(id, author.id, 'next')).id);
  await database.db.run("UPDATE messages SET created_at='2026-01-01 00:00:00' WHERE channel_id=?", [id]);
  assert.equal((await unread()).unread, 1);
  await reader.send('mark_channel_read', { channel_id: id, last_read_message_id: sent.at(-1), last_read_message_created_at: '2026-01-01 00:00:00' });
  assert.equal((await unread()).unread, 0);
  author.leave(); reader.leave();
});

test('several uploads become one message; deleting it or its channel removes the files', async () => {
  const [user, other] = [await member('Uploader'), await member('Other')];
  const { id } = await channel();
  const first = await upload(user, id, 'a.txt', 'one');
  const second = await upload(user, id, 'b.txt', 'three');
  await other.send('complete_file_upload', { upload_id: first, content: 'stolen' });
  assert.equal(other.last('error').upload_id, first);
  await other.send('abort_file_upload', { upload_id: first });
  assert.equal(other.last('file_upload_aborted'), undefined);
  await user.send('complete_file_upload', { upload_id: first, upload_ids: [first, second], content: 'both' });
  assert.equal(user.last('file_upload_completed').upload_id, first);
  const { messages: [message] } = await models.getChannelMessages(id);
  assert.equal(message.content, 'both');
  await user.send('get_messages', { channel_id: id });
  assert.deepEqual(user.last('messages_list').messages[0].attachments.map((item: any) => item.original_name), ['a.txt', 'b.txt']);
  const rows = () => database.db.all<{ storage_name: string }>('SELECT storage_name FROM message_attachments WHERE message_id=?', [message.id]);
  const files = (await rows()).map(row => join(directory, 'files', id, row.storage_name));
  assert.ok(files.every(existsSync), files.join());
  await user.send('delete_message', { channel_id: id, message_id: message.id });
  assert.equal((await rows()).length, 0);
  assert.ok(!files.some(existsSync));

  const third = await upload(user, id, 'c.txt', 'x');
  await user.send('complete_file_upload', { upload_id: third, content: '' });
  const [row] = await database.db.all<{ storage_name: string }>('SELECT storage_name FROM message_attachments');
  await grant(user.id, ['manage_channels']);
  await user.send('delete_channel', { channel_id: id });
  assert.equal((await database.db.all('SELECT 1 FROM message_attachments')).length, 0);
  assert.ok(!existsSync(join(directory, 'files', id, row.storage_name)));
  user.leave(); other.leave();
});

test('unfinished or mixed uploads are refused without a message', async () => {
  const user = await member('Hasty');
  const [a, b] = [await channel(), await channel()];
  const done = await upload(user, a.id, 'a.txt', 'one');
  const elsewhere = await upload(user, b.id, 'b.txt', 'two');
  await user.send('complete_file_upload', { upload_ids: [done, elsewhere] });
  assert.equal(user.last('error').upload_id, done);
  await user.send('begin_file_upload', { channel_id: a.id, file_name: 'c.txt', size_bytes: 9 });
  const partial = user.last('file_upload_ready').upload_id;
  await user.send('complete_file_upload', { upload_ids: [done, partial] });
  assert.match(user.last('error').message, /incomplete/);
  assert.equal((await models.getChannelMessages(a.id)).messages.length, 0);
  // Both are still there to be used.
  await user.send('complete_file_upload', { upload_id: done });
  assert.equal((await models.getChannelMessages(a.id)).messages.length, 1);
  user.leave();
});

test('a role change keeps the avatar of the member', async () => {
  const [boss, user] = [await member('Boss'), await member('Pretty')];
  const admin = (await models.getServerRoles(serverId)).find(role => role.key === 'admin')!;
  await models.setUserServerRoles(serverId, boss.id, [admin.id]);
  await database.db.run("UPDATE users SET avatar_storage_provider='data_dir', avatar_storage_name='me.png', avatar_mime_type='image/png' WHERE id=?", [user.id]);
  const role = await models.createServerRole({ serverId, name: 'Low', color: null });
  await boss.send('assign_member_roles', { serverId, userId: user.id, roleIds: [role.id] });
  const update = boss.last('member_roles_updated');
  assert.ok(update, JSON.stringify(boss.messages.at(-1)));
  assert.match(update.user.avatar_url, /me\.png/);
  boss.leave(); user.leave();
});

test('storage managers can save storage but nothing else', async () => {
  const user = await member('Storage');
  await grant(user.id, ['manage_storage_settings']);
  const before = (await models.getServer())!;
  await user.send('update_server_settings', { serverId, title: 'Taken over', rulesChannelId: null, welcomeChannelId: null, storage: { storageType: 'data_dir' } });
  assert.equal(user.last('error'), undefined);
  assert.equal((await models.getServer())!.title, before.title);
  await user.send('update_server_settings', { serverId, title: 'Taken over', rulesChannelId: null, welcomeChannelId: null });
  assert.equal((await models.getServer())!.title, before.title);
  user.leave();
});

test('leaving cancels a join in progress, and only the same app takes over its dropped call', async () => {
  const pair = ml_dsa87.keygen();
  const app = await member('Caller', undefined, pair);
  const { id } = await channel('voice');
  const room = { id, type: 'voice', router: { rtpCapabilities: {}, close() {} }, peers: new Map() } as unknown as Room;
  rooms.set(id, room);
  const joining = app.send('join_voice_channel', { channel_id: id, session_id: 'one' });
  await app.send('leave_voice_channel', { channel_id: id });
  await joining;
  assert.equal(room.peers.size, 0);
  assert.equal(app.last('voice_channel_joined'), undefined);

  rooms.set(id, room);
  await app.send('join_voice_channel', { channel_id: id, session_id: 'one' });
  assert.equal(room.peers.get(app.id)?.ownerClient, app.client);
  const tab = await member('Caller', undefined, pair);
  await tab.send('join_voice_channel', { channel_id: id, session_id: 'two', takeover: false });
  assert.ok(tab.last('voice_session_taken_over'));
  assert.equal(room.peers.get(app.id)?.ownerClient, app.client);
  // The network changed and the server has not noticed that the old connection is dead.
  const back = await member('Caller', undefined, pair);
  await back.send('join_voice_channel', { channel_id: id, session_id: 'one', takeover: false });
  assert.equal(back.last('voice_session_taken_over'), undefined);
  assert.equal(room.peers.get(app.id)?.ownerClient, back.client);
  app.leave();
  assert.equal(room.peers.get(app.id)?.ownerClient, back.client);
  tab.leave(); back.leave();
  assert.equal(room.peers.size, 0);
});
