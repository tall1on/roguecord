import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

let app: TestServer;
before(async () => { app = await startServer(); });

test('settings are shared by all devices of a member and by nobody else', async () => {
  const channel = await app.channel();
  const ann = await app.member('ann');
  const phone = await app.member('ann', undefined, ann.pair);
  const bob = await app.member('bob');
  await ann.send('set_notification_settings', { level: 'mentions', suppress_everyone: true });
  await Promise.all([
    ann.send('set_notification_settings', { channel_id: channel.id, level: 'all' }),
    ann.send('set_notification_settings', { channel_id: channel.id, mute_for: 3600 })
  ]);
  const { now, settings } = phone.last('notification_settings');
  const [server, own] = [settings.find((entry: any) => !entry.channel_id), settings.find((entry: any) => entry.channel_id)];
  assert.deepEqual(server, { channel_id: null, level: 'mentions', suppress_everyone: true, muted_until: null });
  assert.equal(own.level, 'all');
  assert.ok(Math.abs(own.muted_until - now - 3600_000) < 5000);
  assert.ok(!bob.last('notification_settings'));
  await bob.send('get_notification_settings', {});
  assert.deepEqual(bob.last('notification_settings').settings, []);

  await ann.send('set_notification_settings', { channel_id: channel.id, mute_for: 0 });
  assert.equal(phone.last('notification_settings').settings.find((entry: any) => entry.channel_id).muted_until, 0);
  await ann.send('set_notification_settings', { channel_id: channel.id, mute_for: null, level: null });
  assert.equal(phone.last('notification_settings').settings.length, 1, 'nothing is left to remember for the channel');
});

test('hidden and missing channels look the same, and nonsense changes nothing', async () => {
  const channel = await app.channel();
  const member = await app.member('carl');
  await member.send('set_notification_settings', { channel_id: channel.id, level: 'none' });
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: channel.id, subject_type: 'member', subject_id: member.id, allow: [], deny: ['view_channel'] });
  await member.send('get_notification_settings', {});
  assert.deepEqual(member.last('notification_settings').settings, []);
  for (const channel_id of [channel.id, 'missing', 5]) {
    member.clear();
    await member.send('set_notification_settings', { channel_id, level: 'none' });
    assert.equal(member.last('error').message, 'Channel not found');
  }
  for (const payload of [{ level: 'loud' }, { level: 5 }, { suppress_everyone: 'yes' }, { mute_for: -1 }, { mute_for: 1e12 }, { mute_for: 'long' }]) {
    member.clear();
    await member.send('set_notification_settings', payload);
    assert.equal(member.last('error').message, 'Invalid notification settings');
  }
  const stranger = app.connect();
  for (const type of ['get_notification_settings', 'set_notification_settings', 'mark_channels_read']) await stranger.send(type, {});
  assert.deepEqual(stranger.messages, []);

  await app.models.deleteChannel(channel.id);
  assert.equal((await app.database.db.all('SELECT * FROM notification_settings WHERE channel_id = ?', [channel.id])).length, 0);
});

test('channels can be marked as read, one or all, on every device', async () => {
  const [one, two, hidden] = [await app.channel(), await app.channel(), await app.channel()];
  const [writer, reader] = [await app.member('writer'), await app.member('reader')];
  const tablet = await app.member('reader', undefined, reader.pair);
  await app.models.getChannelUnreadStatesForUser(reader.id);
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: hidden.id, subject_type: 'member', subject_id: reader.id, allow: [], deny: ['view_channel'] });
  for (const { id } of [one, two, hidden]) await app.models.createMessage(id, writer.id, 'hello');
  const unread = async () => (await app.models.getChannelUnreadStatesForUser(reader.id)).filter((entry) => entry.unread).map((entry) => entry.channel_id);
  await reader.send('mark_channels_read', { channel_id: one.id });
  assert.deepEqual(tablet.last('channels_marked_read').channel_ids, [one.id]);
  assert.deepEqual((await unread()).sort(), [two.id, hidden.id].sort());
  await reader.send('mark_channels_read', {});
  assert.ok(!tablet.last('channels_marked_read').channel_ids.includes(hidden.id));
  assert.deepEqual(await unread(), [hidden.id]);
});
