import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { OverrideSubject, OverrideTarget, ServerPermission } from '../src/permissions';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let everyone: string;
type Member = Awaited<ReturnType<TestServer['member']>>;
before(async () => {
  s = await startServer();
  everyone = (await s.models.getServerRoles(s.serverId)).find(({ key }) => key === 'all_users')!.id;
});

const setOverride = (target: string, subject: string, allow: ServerPermission[], deny: ServerPermission[],
  type: OverrideTarget = 'channel', subjectType: OverrideSubject = 'role') =>
  s.models.setPermissionOverride({ target_type: type, target_id: target, subject_type: subjectType, subject_id: subject, allow, deny });
const settled = () => (require('../src/ws/features/accessSync') as typeof import('../src/ws/features/accessSync')).syncAccess();
const types = (c: Member) => c.messages.map(({ type }) => type);
const listed = (c: Member) => c.last('channels_list').channels.map(({ id }: { id: string }) => id);

async function inside(c: Member, channelId: string) {
  await c.send('get_channels', {});
  return { visible: listed(c).includes(channelId), permissions: (() => {
    const { sets, channels } = c.last('channels_list').permissions;
    return sets[channels[channelId]] as string[] | undefined;
  })() };
}

test('a hidden channel does not exist for members: lists, history, live events and writing', async () => {
  const [insider, outsider] = [await s.member('Insider'), await s.member('Outsider')];
  const { id } = await s.channel();
  await setOverride(id, everyone, [], ['view_channel']);
  await setOverride(id, insider.id, ['view_channel'], [], 'channel', 'member');
  assert.equal((await inside(insider, id)).visible, true);
  assert.deepEqual(await inside(outsider, id), { visible: false, permissions: undefined });
  assert.ok(!JSON.stringify(outsider.last('channels_list')).includes(id));

  outsider.clear();
  await insider.send('send_message', { channel_id: id, content: 'secret' });
  const { message } = insider.last('new_message');
  assert.equal(outsider.last('new_message'), undefined);
  await outsider.send('get_messages', { channel_id: id });
  assert.deepEqual(outsider.last('messages_list').messages, []);
  assert.equal(outsider.last('messages_list').history_hidden, true);
  await insider.send('get_messages', { channel_id: id });
  assert.equal(insider.last('messages_list').messages.length, 1);

  for (const [type, payload] of [
    ['send_message', { content: 'hi' }], ['delete_message', { message_id: message.id }],
    ['toggle_message_reaction', { message_id: message.id, emoji: '👍' }],
    ['begin_file_upload', { file_name: 'a.txt', size_bytes: 3 }]
  ] as const) {
    outsider.clear();
    await outsider.send(type, { channel_id: id, ...payload });
    assert.match(outsider.last('error').message, /not found/, type);
  }
  assert.equal((await s.models.getChannelMessages(id)).messages.length, 1);
  insider.leave(); outsider.leave();
});

test('the server checks each permission of a channel by itself', async () => {
  const user = await s.member('Limited');
  const { id } = await s.channel();
  await user.send('send_message', { channel_id: id, content: 'first https://example.com' });
  const { message } = user.last('new_message');

  await setOverride(id, everyone, [], ['send_messages']);
  await user.send('send_message', { channel_id: id, content: 'no' });
  assert.equal(user.last('error').message, 'You cannot write in this channel');

  await setOverride(id, everyone, [], ['attach_files']);
  await user.send('send_message', { channel_id: id, content: 'x', attachments: [{ file_name: 'a.txt', data_base64: 'YQ==' }] });
  assert.equal(user.last('error').message, 'You cannot attach files in this channel');
  await user.send('begin_file_upload', { channel_id: id, file_name: 'a.txt', size_bytes: 1 });
  assert.equal(user.last('file_upload_ready'), undefined);

  // An upload that began before the change cannot be posted after it.
  await setOverride(id, everyone, [], []);
  const uploadId = await s.upload(user, id, 'a.txt', 'one');
  await setOverride(id, everyone, [], ['send_messages']);
  await user.send('complete_file_upload', { upload_id: uploadId });
  assert.equal(user.last('error').upload_id, uploadId);

  await setOverride(id, everyone, [], ['add_reactions']);
  await user.send('toggle_message_reaction', { channel_id: id, message_id: message.id, emoji: '👍' });
  assert.equal(user.last('message_reaction_toggled'), undefined);
  await s.models.toggleMessageReaction(message.id, user.id, '👍');
  await user.send('toggle_message_reaction', { channel_id: id, message_id: message.id, emoji: '👍' });
  assert.deepEqual(user.last('message_reaction_toggled').reactions, [], 'own reactions can be taken back');

  await setOverride(id, everyone, [], ['read_message_history']);
  await user.send('get_messages', { channel_id: id });
  assert.deepEqual(user.last('messages_list').messages, []);
  user.clear();
  await user.send('send_message', { channel_id: id, content: 'reply', reply_to_message_id: message.id });
  assert.equal(user.last('error').message, 'Reply target not found');
  await user.send('send_message', { channel_id: id, content: 'live' });
  assert.equal(user.last('new_message').message.content, 'live');
  assert.equal((await s.models.getChannelMessages(id)).messages.length, 2);

  const { id: folder } = await s.channel('folder');
  await user.send('folder_list_files', { channel_id: folder });
  assert.ok(user.last('folder_files_list'));
  await setOverride(folder, everyone, ['manage_folder_files'], []);
  const file = await s.upload(user, folder, 'f.txt', 'file', 'folder_file');
  await user.send('complete_file_upload', { upload_id: file });
  assert.ok(user.last('folder_upload_success'));
  await setOverride(folder, everyone, [], ['view_channel']);
  user.clear();
  await user.send('folder_list_files', { channel_id: folder });
  await user.send('folder_download_file', { channel_id: folder, file_id: 'any' });
  assert.deepEqual(user.messages.map(({ type, payload }) => type === 'error' && payload.message).filter(Boolean), Array(2).fill('Folder channel not found'));
  user.leave();
});

test('moderating messages can be limited to one channel', async () => {
  const [author, mod] = [await s.member('Author'), await s.member('Channel mod')];
  await s.grant(mod.id, []);
  const [here, there] = [await s.channel(), await s.channel()];
  await setOverride(here.id, mod.id, ['manage_messages'], [], 'channel', 'member');
  for (const { id } of [here, there]) {
    const message = await s.models.createMessage(id, author.id, 'hello');
    await mod.send('delete_message', { channel_id: id, message_id: message.id });
  }
  assert.equal((await s.models.getChannelMessages(here.id)).messages.length, 0);
  assert.equal((await s.models.getChannelMessages(there.id)).messages.length, 1);
  author.leave(); mod.leave();
});

test('open clients follow changes: channels appear, change and disappear, permissions update', async () => {
  const [admin, user] = [await s.member('Admin'), await s.member('Watcher')];
  await s.makeAdmin(admin.id);
  await user.send('get_channels', {});
  await admin.send('get_channels', {});
  await settled();
  user.clear();

  await admin.send('create_channel', { category_id: null, name: 'news', type: 'text' });
  const { channel } = user.last('channel_created');
  assert.equal(channel.name, 'news');
  assert.equal(types(user).filter((type) => type === 'channel_created').length, 1);
  assert.equal(admin.last('channel_created').channel.id, channel.id);

  user.clear();
  await admin.send('set_permission_override', { target_type: 'channel', target_id: channel.id, subject_type: 'role', subject_id: everyone, allow: [], deny: ['send_messages'] });
  const { sets, channels } = user.last('channel_permissions');
  assert.ok(!sets[channels[channel.id]].includes('send_messages'));
  assert.equal(user.last('channel_deleted'), undefined);
  assert.equal(admin.last('permission_overrides').overrides.length, 1);

  await admin.send('set_permission_override', { target_type: 'channel', target_id: channel.id, subject_type: 'role', subject_id: everyone, allow: [], deny: ['view_channel'] });
  assert.deepEqual(user.last('channel_deleted'), { channel_id: channel.id });
  admin.clear(); user.clear();
  await admin.send('reorder_channels', { channels: [{ id: channel.id, position: 40 }] });
  assert.equal(admin.last('channels_reordered').channels.find(({ id }: any) => id === channel.id).position, 40);
  assert.deepEqual(types(user), [], 'nothing leaks about a hidden channel');

  // Another role makes it visible again.
  const role = await s.grant(user.id, []);
  await setOverride(channel.id, role.id, ['view_channel'], []);
  await settled();
  assert.equal(user.last('channel_created').channel.id, channel.id);
  await admin.send('delete_channel', { channel_id: channel.id });
  assert.deepEqual(user.last('channel_deleted'), { channel_id: channel.id });
  assert.equal(await s.database.prisma.channel_permission_overrides.count({ where: { target_id: channel.id } }), 0);
  admin.leave(); user.leave();
});

test('categories pass permissions on, and are hidden with their channels', async () => {
  const user = await s.member('Categorical');
  const category = await s.models.createCategory('Staff', 5);
  const [closed, open] = [await s.channel('text', category.id), await s.channel('text', category.id)];
  await setOverride(category.id, everyone, [], ['view_channel'], 'category');
  await user.send('get_channels', {});
  const categories = () => user.last('channels_list').categories.map(({ id }: { id: string }) => id);
  assert.ok(!categories().includes(category.id));
  await setOverride(open.id, everyone, ['view_channel'], []);
  await user.send('get_channels', {});
  assert.ok(categories().includes(category.id), 'a visible channel needs its category');
  assert.deepEqual([closed.id, open.id].map((id) => listed(user).includes(id)), [false, true]);
  user.leave();
});

test('channel managers stay within their own rights', async () => {
  const [manager, other, boss] = [await s.member('Manager'), await s.member('Other'), await s.member('Boss')];
  const low = await s.grant(other.id, []);
  const own = await s.grant(manager.id, []);
  await s.grant(boss.id, []);
  const category = await s.models.createCategory('Managed', 6);
  const { id } = await s.channel('text', category.id);
  const { id: foreign } = await s.channel();
  await setOverride(category.id, manager.id, ['manage_channels'], [], 'category', 'member');
  const set = async (payload: object) => {
    manager.clear();
    await manager.send('set_permission_override', { target_type: 'channel', target_id: id, subject_type: 'role', subject_id: low.id, allow: [], deny: [], ...payload });
    return manager.last('error')?.message;
  };
  assert.equal(await set({ deny: ['speak'] }), undefined);
  assert.match(await set({ allow: ['mention_everyone'] }), /permissions you have here yourself/);
  assert.equal(await set({ allow: ['manage_channels'] }), undefined, 'what they have, they can pass on');
  assert.match(await set({ subject_id: own.id, allow: ['speak'] }), /below your highest role/);
  assert.match(await set({ subject_type: 'member', subject_id: manager.id, allow: ['speak'] }), /below your highest role/);
  assert.match(await set({ subject_type: 'member', subject_id: boss.id, deny: ['speak'] }), /below your highest role/);
  assert.match(await set({ target_id: foreign, deny: ['speak'] }), /Insufficient/);
  // They cannot lift what was denied to them.
  await setOverride(id, low.id, [], ['mention_everyone']);
  assert.match(await set({}), /permissions you have here yourself/);

  const attempt = async (type: string, payload: object) => {
    manager.clear();
    await manager.send(type, payload);
    return manager.last('error')?.message;
  };
  assert.equal(await attempt('create_channel', { category_id: category.id, name: 'mine', type: 'text' }), undefined);
  assert.match(await attempt('create_channel', { category_id: null, name: 'elsewhere', type: 'text' }), /Insufficient/);
  assert.match(await attempt('create_category', { name: 'more' }), /Insufficient/);
  assert.match(await attempt('reorder_channels', { channels: [{ id: foreign, category_id: category.id, position: 0 }] }), /Insufficient/);
  assert.match(await attempt('delete_channel', { channel_id: foreign }), /Insufficient/);
  assert.equal(await attempt('delete_channel', { channel_id: id }), undefined);
  manager.leave(); other.leave(); boss.leave();
});

test('the rights of all members can be edited and stay off', async () => {
  const [admin, user] = [await s.member('Role admin'), await s.member('Plain')];
  await s.makeAdmin(admin.id);
  const { id } = await s.channel();
  const role = (await s.models.getServerRoleById(s.serverId, everyone))!;
  const save = (permissions: string[]) => admin.send('update_server_role', { serverId: s.serverId, roleId: everyone, name: role.name, permissions });
  await save(role.permissions.filter((key) => key !== 'send_messages'));
  await user.send('send_message', { channel_id: id, content: 'no' });
  assert.equal(user.last('error').message, 'You cannot write in this channel');
  await save(role.permissions);
  await user.send('send_message', { channel_id: id, content: 'yes' });
  assert.equal(user.last('new_message').message.content, 'yes');
  admin.leave(); user.leave();
});

test('calls respect connect, speak and sharing, also when rights change during a call', async () => {
  const [speaker, listener] = [await s.member('Speaker'), await s.member('Listener')];
  const { id } = await s.channel('voice');
  const room = s.room(id);
  await setOverride(id, everyone, [], ['connect']);
  await speaker.send('join_voice_channel', { channel_id: id });
  assert.equal(speaker.last('error').message, 'You cannot join this channel');
  assert.equal(room.peers.size, 0);
  await setOverride(id, everyone, [], []);
  s.room(id);
  await speaker.send('join_voice_channel', { channel_id: id });
  await listener.send('join_voice_channel', { channel_id: id });
  const live = s.rooms.get(id)!;
  assert.equal(live.peers.size, 2);

  const peer = live.peers.get(speaker.id)!;
  const produced: any[] = [];
  const transport: any = { id: 't', close() {}, produce: async ({ kind, appData }: any) => {
    const producer = { id: `p${produced.length}`, kind, appData, paused: false, closed: false, rtpParameters: { codecs: [] },
      pause: async () => { producer.paused = true; }, resume: async () => { producer.paused = false; }, close: () => { producer.closed = true; } };
    produced.push(producer);
    return producer;
  } };
  peer.transports.set('t', transport);
  const produce = (kind: string, source: string) => speaker.send('produce', { channel_id: id, transport_id: 't', kind, source, rtpParameters: {} });
  await produce('audio', 'mic');
  await produce('video', 'camera');
  assert.deepEqual(produced.map(({ paused }) => paused), [false, false]);

  await setOverride(id, everyone, [], ['speak', 'stream_video']);
  await settled();
  assert.equal(produced[0].paused, true);
  assert.equal(produced[1].closed, true);
  assert.equal(listener.last('producer_closed').producer_id, 'p1');
  await speaker.send('voice_state_update', { channel_id: id, isMuted: false, isDeafened: false });
  assert.equal(produced[0].paused, true, 'unmuting does not help');
  await produce('video', 'camera');
  assert.equal(produced.length, 2);
  assert.match(speaker.last('webrtc_error').message, /cannot share/);
  await setOverride(id, everyone, [], []);
  await settled();
  assert.equal(produced[0].paused, false);

  await setOverride(id, speaker.id, [], ['view_channel'], 'channel', 'member');
  await settled();
  assert.deepEqual([...live.peers.keys()], [listener.id]);
  assert.deepEqual(speaker.last('voice_session_taken_over'), { channel_id: id, reason: 'no_access' });
  assert.equal(listener.last('user_left_voice').user_id, speaker.id);
  await speaker.send('get_channels', {});
  assert.deepEqual(speaker.last('voice_participants_list').participants[id], undefined);
  speaker.leave(); listener.leave();
});

test('files need a link that this server signed', () => {
  const { signFilePath, hasValidFileSignature } = require('../src/storage/fileSignature') as typeof import('../src/storage/fileSignature');
  const now = Date.now(), day = 24 * 60 * 60 * 1000;
  const url = (path: string) => new URL(path, 'http://localhost');
  const signed = signFilePath('/files/c/a%20b.png', now);
  assert.ok(hasValidFileSignature(url(signed), now));
  assert.ok(hasValidFileSignature(url(signed), now + 7 * day));
  assert.ok(!hasValidFileSignature(url(signed), now + 9 * day));
  assert.ok(!hasValidFileSignature(url(signed.replace('/c/', '/d/')), now));
  assert.ok(!hasValidFileSignature(url(signed.replace(/e=\d+/, `e=${now + 99 * day}`)), now));
  assert.ok(!hasValidFileSignature(url('/files/c/a%20b.png'), now));
});

test('several members can join a new server at the same moment', async () => {
  await s.database.db.run("DELETE FROM users WHERE public_key = '__system__'");
  const joined = await Promise.all(['one', 'two', 'three'].map((name) => s.member(name)));
  for (const { messages } of joined) assert.deepEqual(messages.filter(({ type }) => type === 'error'), []);
});
