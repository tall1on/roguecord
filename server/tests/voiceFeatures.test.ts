import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { ServerPermission } from '../src/permissions';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let everyone: string;
const audits: any[] = [];
type Member = Awaited<ReturnType<TestServer['member']>>;
before(async () => {
  s = await startServer();
  everyone = (await s.models.getServerRoles(s.serverId)).find(({ key }) => key === 'all_users')!.id;
  (require('../src/audit') as typeof import('../src/audit')).setAuditWriter(async (entry) => { audits.push(entry); });
});

const setOverride = (target: string, subject: string, allow: ServerPermission[], deny: ServerPermission[], subject_type: 'role' | 'member' = 'role') =>
  s.models.setPermissionOverride({ target_type: 'channel', target_id: target, subject_type, subject_id: subject, allow, deny });
const settled = () => (require('../src/ws/features/accessSync') as typeof import('../src/ws/features/accessSync')).syncAccess();
// An empty call disappears, and a new one would need a media worker.
const join = (c: Member, id: string, more: object = {}) => {
  if (!s.rooms.has(id)) s.room(id);
  return c.send('join_voice_channel', { channel_id: id, voice_version: 2, ...more });
};
const inCall = (id: string) => [...s.rooms.get(id)?.peers.keys() ?? []];
const voice = async () => {
  const { id } = await s.channel('voice');
  s.room(id);
  return id;
};
const settings = (channel_id: string, more: object = {}) => ({ channel_id, user_limit: 0, audio_bitrate: null, ...more });

function fakeStream(kind = 'audio') {
  const stream: any = { id: `s${Math.random()}`, kind, paused: false, closed: false, appData: { source: 'mic' },
    pause: async () => { stream.paused = true; }, resume: async () => { stream.paused = false; }, close: () => { stream.closed = true; } };
  return stream;
}

test('voice channel settings need manage_channels and valid values, and reach everybody', async () => {
  const [user, manager] = [await s.member('A1'), await s.member('A2')];
  const id = await voice();
  await user.send('get_channels', {});
  await user.send('update_voice_channel', settings(id, { user_limit: 5 }));
  assert.equal(user.last('error').message, 'Insufficient permissions to edit this channel');
  await setOverride(id, manager.id, ['manage_channels'], [], 'member');
  for (const bad of [{ user_limit: 100 }, { user_limit: -1 }, { user_limit: '5' }, { user_limit: 1.5 }, { audio_bitrate: 7 }, { audio_bitrate: 385 },
    { audio_bitrate: 'x' }, { audio_bitrate: undefined }, { password: 5 }, { password: 'x'.repeat(129) }, { password: {} }]) {
    manager.clear();
    await manager.send('update_voice_channel', settings(id, bad));
    assert.ok(manager.last('error'), JSON.stringify(bad));
    assert.equal(manager.last('voice_channel_updated'), undefined);
  }
  const text = await s.channel('text');
  await setOverride(text.id, manager.id, ['manage_channels'], [], 'member');
  await manager.send('update_voice_channel', settings(text.id));
  assert.equal(manager.last('error').message, 'Voice channel not found');

  await manager.send('update_voice_channel', settings(id, { user_limit: 5, audio_bitrate: 64, password: 'open sesame' }));
  assert.deepEqual(manager.last('voice_channel_updated'), { channel_id: id });
  const seen = user.last('channels_reordered').channels.find((channel: any) => channel.id === id);
  assert.equal(seen.user_limit, 5);
  assert.equal(seen.audio_bitrate, 64);
  assert.equal(seen.has_password, 1);
  const { hash } = (await s.database.prisma.voice_channel_passwords.findUnique({ where: { channel_id: id } }))!;
  const everything = JSON.stringify([user.messages, manager.messages, audits]);
  for (const secret of ['open sesame', hash]) assert.ok(!everything.includes(secret));
  assert.deepEqual(audits.at(-1).details, { user_limit: { from: 0, to: 5 }, audio_bitrate: { from: null, to: 64 }, password: 'set' });

  await manager.send('update_voice_channel', settings(id));
  assert.equal((await s.models.getChannelById(id))!.has_password, 1, 'no password field keeps it');
  await manager.send('update_voice_channel', settings(id, { password: null }));
  assert.equal((await s.models.getChannelById(id))!.has_password, 0);
  assert.equal(await s.database.prisma.voice_channel_passwords.count({ where: { channel_id: id } }), 0);
  user.leave(); manager.leave();
});

test('a full channel refuses, except for those who pass the limit and people already in it', async () => {
  const [first, second, mover, old] = [await s.member('B1'), await s.member('B2'), await s.member('B3'), await s.member('B4')];
  const id = await voice();
  await s.models.updateVoiceChannel(id, { user_limit: 1, audio_bitrate: null });
  await join(first, id);
  await join(second, id);
  assert.deepEqual(second.last('voice_join_refused'), { channel_id: id, reason: 'full', message: 'This channel is full' });
  assert.deepEqual(inCall(id), [first.id]);
  await old.send('join_voice_channel', { channel_id: id });
  assert.equal(old.last('voice_join_refused'), undefined);
  assert.equal(old.last('error').message, 'This channel is full');
  assert.equal(old.last('voice_session_taken_over').channel_id, id, 'older clients leave the call they thought they were in');
  await join(first, id);
  assert.ok(first.messages.filter(({ type }) => type === 'voice_channel_joined').length === 2);
  await setOverride(id, mover.id, ['bypass_voice_limits'], [], 'member');
  await join(mover, id);
  assert.equal(inCall(id).length, 2);
  // Many at once do not get around it.
  const crowded = await voice();
  await s.models.updateVoiceChannel(crowded, { user_limit: 2, audio_bitrate: null });
  await Promise.all([first, second, mover, old].map((c) => join(c, crowded)));
  assert.equal(inCall(crowded).length, 2);
  for (const c of [first, second, mover, old]) c.leave();
});

test('a password is asked for, limited per member and address, and passed by some rights', async () => {
  const id = await voice();
  await s.models.updateVoiceChannel(id, { user_limit: 0, audio_bitrate: null, password: 'geheim' });
  const [guest, guesser, neighbour, passing] = [await s.member('C1', '192.0.2.7'), await s.member('C2', '192.0.2.8'), await s.member('C3', '192.0.2.8'), await s.member('C4', '192.0.2.9')];
  await join(guest, id);
  assert.equal(guest.last('voice_join_refused').reason, 'password');
  for (const password of ['nope', '', 5, { a: 1 }, 'x'.repeat(500)]) {
    await join(guest, id, { password });
    assert.match(guest.last('voice_join_refused').reason, /password/);
  }
  assert.equal(inCall(id).length, 0);
  await join(guest, id, { password: 'geheim' });
  assert.deepEqual(inCall(id), [guest.id]);

  for (let i = 0; i < 5; i++) await join(guesser, id, { password: `guess${i}` });
  assert.equal(guesser.last('voice_join_refused').reason, 'wrong_password');
  await join(guesser, id, { password: 'geheim' });
  assert.equal(guesser.last('voice_join_refused').reason, 'too_many_attempts');
  await join(neighbour, id, { password: 'geheim' });
  assert.ok(neighbour.last('voice_channel_joined'), 'others at the same address are not locked out by one of them');
  await setOverride(id, passing.id, ['bypass_voice_limits'], [], 'member');
  await join(passing, id);
  assert.ok(passing.last('voice_channel_joined'));
  for (const c of [guest, guesser, neighbour, passing]) c.leave();
});

test('muting by others needs the right and a higher role, silences for real, and survives a reconnect', async () => {
  const [target, moderator, equal, viewer] = [await s.member('D1'), await s.member('D2'), await s.member('D3'), await s.member('D4')];
  await s.grant(moderator.id, ['mute_members', 'deafen_members']);
  const id = await voice();
  s.room(id);
  for (const c of [target, moderator, equal, viewer]) await join(c, id);
  const peer = s.rooms.get(id)!.peers.get(target.id)!;
  const [mic, sharedSound, heard, video] = [fakeStream(), fakeStream(), fakeStream(), fakeStream('video')];
  sharedSound.appData.source = 'screen-audio';
  peer.producers.set(mic.id, mic).set(sharedSound.id, sharedSound);
  peer.consumers.set(heard.id, heard).set(video.id, video);
  const restrict = (c: Member, kind: unknown, active: unknown, user_id = target.id) => c.send('voice_restrict_member', { channel_id: id, user_id, kind, active });

  await restrict(viewer, 'mute', true);
  assert.equal(viewer.last('error').message, 'Insufficient permissions');
  await setOverride(id, equal.id, ['mute_members'], [], 'member');
  await restrict(equal, 'mute', true);
  assert.match(equal.last('error').message, /below your highest role/);
  await restrict(moderator, 'mute', true, moderator.id);
  assert.match(moderator.last('error').message, /below your highest role/);
  for (const [kind, active] of [['x', true], ['mute', 'yes'], [undefined, undefined]]) {
    moderator.clear();
    await restrict(moderator, kind, active);
    assert.equal(moderator.last('error').message, 'Invalid request');
  }
  assert.equal(mic.paused, false);

  await restrict(moderator, 'mute', true);
  assert.deepEqual([mic.paused, sharedSound.paused, heard.paused], [true, true, false]);
  assert.equal(viewer.last('voice_state_updated').isServerMuted, true);
  assert.equal(audits.at(-1).action, 'voice.mute');
  await target.send('voice_state_update', { channel_id: id, isMuted: false, isDeafened: false });
  assert.equal(mic.paused, true, 'unmuting oneself does not help');
  await target.send('voice_restrict_member', { channel_id: id, user_id: target.id, kind: 'mute', active: false });
  assert.equal(mic.paused, true);

  await restrict(moderator, 'deafen', true);
  assert.deepEqual([heard.paused, video.paused], [true, false]);
  await target.send('resume_consumer', { channel_id: id, consumer_id: heard.id });
  assert.equal(heard.paused, true, 'the client cannot turn its sound back on');
  await restrict(moderator, 'deafen', false);
  assert.equal(heard.paused, false);
  assert.equal(audits.at(-1).action, 'voice.undeafen');

  target.leave();
  const back = await s.member('D1', undefined, target.pair);
  assert.equal(back.id, target.id);
  await join(back, id);
  assert.equal(back.last('voice_channel_joined').users.find((user: any) => user.id === back.id).isServerMuted, true);
  await viewer.send('get_channels', {});
  assert.equal(viewer.last('voice_participants_list').participants[id].find((user: any) => user.id === back.id).isServerMuted, true);
  // It counts in every channel, because the moderator has the right everywhere.
  const other = await voice();
  await join(back, other);
  assert.equal(s.rooms.get(other)!.peers.get(back.id)!.isServerMuted, true);
  await restrict(moderator, 'mute', false);
  assert.equal(s.rooms.get(id)!.peers.get(back.id)!.isServerMuted, false);
  for (const c of [back, moderator, equal, viewer]) c.leave();
});

test('a right in one channel mutes only there', async () => {
  const [target, local] = [await s.member('E1'), await s.member('E2')];
  await s.grant(local.id, []);
  const [here, there] = [await voice(), await voice()];
  await setOverride(here, local.id, ['mute_members'], [], 'member');
  await join(target, here);
  await join(local, here);
  await local.send('voice_restrict_member', { channel_id: here, user_id: target.id, kind: 'mute', active: true });
  assert.equal(s.rooms.get(here)!.peers.get(target.id)!.isServerMuted, true);
  await join(target, there);
  assert.equal(s.rooms.get(there)!.peers.get(target.id)!.isServerMuted, false);
  // And it cannot lift what somebody with the right everywhere did.
  const boss = await s.member('E3');
  await s.grant(boss.id, ['mute_members']);
  await boss.send('voice_restrict_member', { channel_id: here, user_id: target.id, kind: 'mute', active: true });
  await local.send('voice_restrict_member', { channel_id: here, user_id: target.id, kind: 'mute', active: false });
  assert.match(local.last('error').message, /whole server/);
  assert.equal(s.rooms.get(here)!.peers.get(target.id)!.isServerMuted, true);
  for (const c of [target, local, boss]) c.leave();
});

test('moving needs the right in both channels and gets people into closed ones', async () => {
  const [target, mover, old] = [await s.member('F1'), await s.member('F2'), await s.member('F3')];
  await s.grant(mover.id, []);
  const [from, to] = [await voice(), await voice()];
  const move = (user = target, target_channel_id = to) => mover.send('voice_move_member', { channel_id: from, user_id: user.id, target_channel_id });
  await join(target, from);
  await old.send('join_voice_channel', { channel_id: from });
  await move();
  assert.equal(mover.last('error').message, 'Insufficient permissions');
  await setOverride(from, mover.id, ['move_members'], [], 'member');
  await move();
  assert.equal(mover.last('error').message, 'You cannot move members to this channel');
  await setOverride(to, mover.id, ['move_members'], [], 'member');
  await setOverride(to, everyone, [], ['connect']);
  await s.models.updateVoiceChannel(to, { user_limit: 1, audio_bitrate: null, password: 'secret' });
  await join(mover, to);
  assert.deepEqual(inCall(to), []);
  await join(target, to);
  assert.equal(target.last('voice_join_refused').reason, 'no_access');

  await move();
  assert.deepEqual(target.last('voice_moved'), { from_channel_id: from, channel_id: to, reason: 'moved' });
  assert.ok(!inCall(from).includes(target.id));
  assert.equal(audits.at(-1).action, 'voice.move');
  await join(target, to);
  assert.deepEqual(inCall(to), [target.id]);
  await settled();
  assert.deepEqual(inCall(to), [target.id], 'being moved there counts as being allowed there');
  // A dropped connection does not end that, leaving does.
  (target.client.ws as any).readyState = 3;
  target.leave();
  const back = await s.member('F1', undefined, target.pair);
  await join(back, to);
  assert.deepEqual(inCall(to), [back.id]);
  await back.send('leave_voice_channel', { channel_id: to });
  await join(back, to);
  assert.equal(back.last('voice_join_refused').reason, 'no_access');

  await move(old);
  assert.equal(old.last('voice_moved'), undefined);
  assert.deepEqual(old.last('voice_session_taken_over'), { channel_id: from, reason: 'moved' }, 'older clients cannot follow, but leave');

  await join(back, from);
  await setOverride(to, back.id, [], ['view_channel'], 'member');
  await move(back);
  assert.equal(mover.last('error').message, 'They cannot see this channel');
  const hidden = await voice();
  await setOverride(hidden, everyone, [], ['view_channel']);
  await move(back, hidden);
  assert.equal(mover.last('error').message, 'Channel not found');
  const drive = await s.channel('drive');
  await setOverride(drive.id, mover.id, ['move_members'], [], 'member');
  await move(back, drive.id);
  assert.match(mover.last('error').message, /only be moved to voice/);

  await mover.send('voice_disconnect_member', { channel_id: from, user_id: back.id });
  assert.deepEqual(back.last('voice_session_taken_over'), { channel_id: from, reason: 'disconnected' });
  assert.deepEqual(inCall(from), []);
  assert.equal(audits.at(-1).action, 'voice.disconnect');
  for (const c of [back, mover, old]) c.leave();
});

test('without use_voice_activity only a held key is sent; priority needs its right', async () => {
  const [user, listener, old] = [await s.member('G1'), await s.member('G2'), await s.member('G3')];
  const id = await voice();
  await setOverride(id, everyone, [], ['use_voice_activity']);
  await join(user, id);
  await join(listener, id);
  await old.send('join_voice_channel', { channel_id: id });
  const room = s.rooms.get(id)!;
  const add = (c: Member) => { const mic = fakeStream(); room.peers.get(c.id)!.producers.set(mic.id, mic); return mic; };
  const [mic, oldMic] = [add(user), add(old)];
  for (const c of [user, old]) await c.send('voice_state_update', { channel_id: id, isMuted: false, isDeafened: false });
  assert.deepEqual([mic.paused, oldMic.paused], [true, false]);
  await user.send('voice_talking', { channel_id: id, talking: true });
  assert.equal(mic.paused, false);
  await user.send('voice_talking', { channel_id: id, talking: false });
  assert.equal(mic.paused, true);

  await user.send('voice_priority', { channel_id: id, active: true });
  assert.equal(listener.last('voice_priority_changed'), undefined);
  await setOverride(id, user.id, ['priority_speaker'], [], 'member');
  await user.send('voice_priority', { channel_id: id, active: true });
  assert.deepEqual(listener.last('voice_priority_changed'), { channel_id: id, user_id: user.id, active: true });
  await user.send('voice_state_update', { channel_id: id, isMuted: true, isDeafened: false });
  assert.equal(listener.last('voice_priority_changed').active, false);
  await user.send('voice_state_update', { channel_id: id, isMuted: false, isDeafened: false });
  await user.send('voice_priority', { channel_id: id, active: true });
  await setOverride(id, user.id, [], [], 'member');
  await settled();
  assert.equal(listener.last('voice_priority_changed').active, false);
  for (const c of [user, listener, old]) c.leave();
});

test('the AFK channel is off by default, takes idle people and lets nobody speak', async () => {
  const { checkAfk } = require('../src/ws/features/voiceActivity') as typeof import('../src/ws/features/voiceActivity');
  const [idle, active, sharing, driver, old, admin] = [await s.member('H1'), await s.member('H2'), await s.member('H3'), await s.member('H4'), await s.member('H5'), await s.member('H6')];
  const [id, afk] = [await voice(), await voice()];
  const drive = await s.channel('drive');
  s.room(drive.id, 'drive');
  for (const c of [idle, active, sharing]) await join(c, id);
  await old.send('join_voice_channel', { channel_id: id });
  await join(driver, drive.id);
  const later = Date.now() + 6 * 60_000;
  await checkAfk(later);
  assert.equal(inCall(id).length, 4);

  const update = (channel_id: unknown, minutes: unknown) => admin.send('update_voice_afk', { channel_id, minutes });
  await update(afk, 5);
  assert.match(admin.last('error').message, /Insufficient/);
  await s.grant(admin.id, ['manage_server_settings']);
  for (const [channel, minutes] of [[afk, 0], [afk, 61], [afk, 'x'], [afk, 1.5], ['nope', 5], [drive.id, 5], [{}, 5]]) {
    admin.clear();
    await update(channel, minutes);
    assert.ok(admin.last('error'), JSON.stringify([channel, minutes]));
  }
  await update(afk, 5);
  assert.deepEqual(admin.last('voice_afk_updated'), { channel_id: afk, minutes: 5 });
  assert.equal((await s.models.getChannelById(afk))!.afk_minutes, 5);

  const room = s.rooms.get(id)!;
  room.peers.get(active.id)!.lastActiveAt = later - 1000;
  room.peers.get(sharing.id)!.offers = new Map([['screen', { viewers: new Map() } as any]]);
  await checkAfk(later);
  assert.deepEqual(idle.last('voice_moved'), { from_channel_id: id, channel_id: afk, reason: 'afk' });
  assert.deepEqual(inCall(id).sort(), [active.id, sharing.id, old.id].sort());
  assert.deepEqual(inCall(drive.id), [driver.id]);
  await join(idle, afk);
  const mic = fakeStream();
  s.rooms.get(afk)!.peers.get(idle.id)!.producers.set(mic.id, mic);
  await idle.send('voice_state_update', { channel_id: afk, isMuted: false, isDeafened: false });
  assert.equal(mic.paused, true);
  // Another channel replaces it, and deleting the channel turns it off.
  await update(id, 10);
  assert.equal((await s.models.getChannelById(afk))!.afk_minutes, null);
  assert.equal(mic.paused, false);
  await update(null, null);
  assert.equal((await s.models.getChannels()).filter(({ afk_minutes }) => afk_minutes != null).length, 0);
  for (const c of [idle, active, sharing, driver, old, admin]) c.leave();
});

test('members with the right make a temporary channel that they manage and that disappears', async () => {
  const { deleteIfEmpty } = require('../src/ws/features/voiceChannels') as typeof import('../src/ws/features/voiceChannels');
  const [owner, other] = [await s.member('I1'), await s.member('I2')];
  const category = await s.models.createCategory('Temporary', 9);
  const create = (more: object = {}) => owner.send('create_temporary_channel', { category_id: category.id, name: ' My  room ', ...more });
  await create();
  assert.equal(owner.last('error').message, 'You cannot create temporary channels here');
  await s.models.setPermissionOverride({ target_type: 'category', target_id: category.id, subject_type: 'role', subject_id: everyone, allow: ['create_temporary_channels'], deny: [] });
  for (const bad of [{ name: '' }, { name: 5 }, { name: 'x'.repeat(65) }, { user_limit: 100 }, { password: 7 }, { category_id: 'nope' }, { category_id: null }]) {
    owner.clear();
    await create(bad);
    assert.ok(owner.last('error'), JSON.stringify(bad));
    assert.equal(owner.last('temporary_channel_created'), undefined);
  }
  await create({ user_limit: 3, password: 'pw' });
  const id = owner.last('temporary_channel_created').channel_id;
  const channel = (await s.models.getChannelById(id))!;
  assert.deepEqual([channel.name, channel.user_limit, channel.has_password, channel.temporary_owner_id], ['My room', 3, 1, owner.id]);
  await other.send('update_voice_channel', settings(id));
  assert.match(other.last('error').message, /Insufficient/);
  await owner.send('update_voice_channel', settings(id, { user_limit: 4 }));
  assert.ok(owner.last('voice_channel_updated'));

  owner.clear();
  await Promise.all([create(), create(), create()]);
  assert.equal(owner.messages.filter(({ type }) => type === 'temporary_channel_created').length, 1, 'two at a time');

  s.room(id);
  await join(owner, id);
  await deleteIfEmpty(id);
  assert.ok(await s.models.getChannelById(id), 'not while somebody is in it');
  await owner.send('leave_voice_channel', { channel_id: id });
  await Promise.all([deleteIfEmpty(id), join(other, id, { password: 'pw' })]);
  const gone = !(await s.models.getChannelById(id));
  assert.equal(gone, !inCall(id).length, 'either the channel is gone or somebody is in it, never both');
  if (gone) assert.equal(other.last('voice_join_refused').reason, 'not_found');
  if (!gone) { await other.send('leave_voice_channel', { channel_id: id }); await deleteIfEmpty(id); }
  assert.equal(await s.database.prisma.voice_channel_passwords.count({ where: { channel_id: id } }), 0);
  assert.equal(await s.database.prisma.channel_permission_overrides.count({ where: { target_id: id } }), 0);
  const permanent = await voice();
  s.rooms.delete(permanent);
  await deleteIfEmpty(permanent);
  assert.ok(await s.models.getChannelById(permanent), 'normal channels stay');
  owner.leave(); other.leave();
  await settled();
});
