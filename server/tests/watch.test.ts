import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { before, test } from 'node:test';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { startServer, type TestServer } from './harness';

let app: TestServer;
before(async () => { app = await startServer(); });

const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

/** A member with an inbox. `watch` opens the background connection of their app. */
async function enrolled(name: string) {
  const { createMailbox } = await import('../../client/src/utils/inboxCrypto');
  const seed = crypto.randomBytes(32);
  const pair = ml_dsa87.keygen(seed);
  const member = await app.member(name, undefined, pair);
  const box = await createMailbox({ algorithm: 'ML-DSA-87', publicKey: 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64'), seed: seed.toString('base64') });
  await member.send('dm:register', box.registration);
  const login = async () => {
    const socket = app.connect();
    await socket.send('dm:hello', {});
    const { device, ...proof } = await box.login(socket.last('dm:challenge'), 'wss://chat.example', null as any);
    await socket.send('dm:login', proof);
    return socket;
  };
  const watch = async () => {
    const socket = await login();
    await socket.send('dm:watch', {});
    return socket;
  };
  return { ...member, login, watch };
}

test('an app hears about a server it does not have open, and only then', async () => {
  const channel = await app.channel();
  const [writer, reader] = [await app.member('writer'), await enrolled('reader')];
  const [plain, watcher] = [await reader.login(), await reader.watch()];
  await settle();
  const first = watcher.last('dm:watch_state');
  assert.deepEqual([first.unread, first.mentions, first.server.id], [false, 0, app.serverId]);

  watcher.clear();
  await writer.send('send_message', { channel_id: channel.id, content: `Hello **you** <@${reader.id}> ||secret|| in <#${channel.id}>` });
  await settle(50);
  assert.deepEqual([watcher.last('dm:watch_state').unread, watcher.last('dm:watch_state').mentions], [true, 1]);
  const { id, ...message } = watcher.last('dm:watch_message');
  assert.deepEqual(message, {
    channel_id: channel.id, channel: channel.name, author: 'writer', mention: true, text: `Hello you @reader (spoiler) in #${channel.name}`
  });
  assert.ok(!plain.messages.some(({ type }) => type.startsWith('dm:watch')), 'older apps do not ask for it');
  assert.ok(!watcher.messages.some(({ type }) => !type.startsWith('dm:')), 'nothing else of the server');

  await reader.send('mark_channels_read', {});
  await settle();
  assert.deepEqual([watcher.last('dm:watch_state').unread, watcher.last('dm:watch_state').mentions], [false, 0]);
  watcher.clear();
  await reader.send('send_message', { channel_id: channel.id, content: 'mine' });
  await settle();
  assert.deepEqual(watcher.messages, [], 'own messages are no news');
});

test('settings, do not disturb and hidden channels are respected', async () => {
  const [open, hidden] = [await app.channel(), await app.channel()];
  const [writer, reader] = [await app.member('author'), await enrolled('quiet')];
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: hidden.id, subject_type: 'member', subject_id: reader.id, allow: [], deny: ['view_channel'] });
  const watcher = await reader.watch();
  await settle();
  const post = async (channel_id: string, content: string) => {
    watcher.clear();
    await writer.send('send_message', { channel_id, content });
    await settle(50);
    return watcher.messages.map(({ type }) => type);
  };
  assert.deepEqual(await post(hidden.id, `<@${reader.id}>`), []);
  assert.deepEqual(await post(open.id, `see <#${hidden.id}>`), ['dm:watch_state', 'dm:watch_message']);
  assert.equal(watcher.last('dm:watch_message').text, 'see #unknown channel');

  await reader.send('set_notification_settings', { level: 'mentions' });
  await settle();
  assert.deepEqual(await post(open.id, 'nothing for them'), []);
  assert.deepEqual(await post(open.id, `<@${reader.id}>`), ['dm:watch_state', 'dm:watch_message']);

  await reader.send('set_presence', { status: 'dnd' });
  await settle();
  assert.deepEqual(await post(open.id, `<@${reader.id}>`), ['dm:watch_state'], 'counted, but quiet');
  await reader.send('set_presence', { status: 'online' });

  await reader.send('mark_channels_read', {});
  await reader.send('set_notification_settings', { channel_id: open.id, mute_for: 600 });
  await settle();
  await post(open.id, 'muted');
  assert.ok(!watcher.last('dm:watch_state')?.unread, 'a muted channel shows nothing');
  await reader.send('set_notification_settings', { channel_id: open.id, mute_for: 1 });
  for (let i = 0; i < 50 && !watcher.last('dm:watch_state')?.unread; i++) await settle(100);
  assert.equal(watcher.last('dm:watch_state').unread, true, 'until the mute ends');
});

test('deleting what was unread, and a new name, reach the app', async () => {
  const channel = await app.channel();
  const [admin, reader] = [await app.member('boss'), await enrolled('watching')];
  await app.makeAdmin(admin.id);
  const watcher = await reader.watch();
  await admin.send('send_message', { channel_id: channel.id, content: `<@${reader.id}>` });
  await settle();
  assert.equal(watcher.last('dm:watch_state').mentions, 1);
  await admin.send('delete_message', { channel_id: channel.id, message_id: watcher.last('dm:watch_message').id });
  await settle();
  assert.deepEqual([watcher.last('dm:watch_state').unread, watcher.last('dm:watch_state').mentions], [false, 0]);
  await admin.send('update_server_settings', { serverId: app.serverId, title: 'Another name', rulesChannelId: null, welcomeChannelId: null });
  await settle();
  assert.equal(watcher.last('dm:watch_state').server.title, 'Another name', JSON.stringify(admin.messages.at(-1)));
});

test('members whose app watches are online, and removed ones stop watching', async () => {
  const channel = await app.channel();
  const [admin, reader] = [await app.member('mod'), await enrolled('away')];
  await app.makeAdmin(admin.id);
  const status = () => admin.last('user_presence_updated')?.user;
  const watcher = await reader.watch();
  admin.clear();
  reader.leave();
  await settle(50);
  assert.equal(status(), undefined, 'still there');
  await admin.send('send_message', { channel_id: channel.id, content: '@here' });
  await settle(50);
  assert.equal(watcher.last('dm:watch_message').mention, true);

  watcher.leave();
  await settle(50);
  assert.deepEqual([status().id, status().effective_presence_status], [reader.id, 'offline']);

  const again = await reader.watch();
  await settle(50);
  assert.equal(status().effective_presence_status, 'online');
  await admin.send('kick_member', { targetUserId: reader.id, reason: 'test', deleteMode: 'none' });
  await settle(50);
  again.clear();
  await admin.send('send_message', { channel_id: channel.id, content: 'after' });
  await settle(50);
  assert.deepEqual(again.messages, []);
  assert.equal(again.client.ws.readyState, 3);
  assert.ok(!app.connectionManager.isUserOnline(reader.id));
  assert.equal((await app.models.getPendingModerationActions(reader.id)).length, 1, 'they learn why when they come back');
});

test('an app hears about events its member is interested in on a server it does not have open', async () => {
  const { startEvents } = require('../src/ws/features/events') as typeof import('../src/ws/features/events');
  const channel = await app.channel('voice');
  const [admin, fan, stranger] = [await app.member('host'), await enrolled('fan'), await enrolled('stranger')];
  await app.makeAdmin(admin.id);
  const [watcher, other] = [await fan.watch(), await stranger.watch()];
  const create = async (name: string) => {
    await admin.send('create_event', { name, channel_id: channel.id, starts_at: Date.now() + 3_600_000, time_zone: 'UTC' });
    const id = admin.last('event_saved').event_id as string;
    await fan.send('set_event_interest', { event_id: id, interested: true });
    return id;
  };
  const start = async (id: string) => {
    await app.database.prisma.events.update({ where: { id }, data: { starts_at: Date.now() - 1000 } });
    await startEvents();
  };
  const id = await create('Party');
  await settle();
  await start(id);
  const { starts_at, ...event } = watcher.last('dm:watch_event');
  assert.deepEqual(event, { kind: 'start', id, name: 'Party', channel_id: channel.id, channel: channel.name, location: null });
  assert.ok(starts_at < Date.now());
  assert.equal(other.last('dm:watch_event'), undefined);

  await fan.send('set_notification_settings', { channel_id: null, mute_for: 3600 });
  const quiet = await create('Quiet party');
  await settle();
  watcher.clear();
  await start(quiet);
  assert.equal(watcher.last('dm:watch_event'), undefined, 'not from a muted server');
});
