import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Worker } from 'mediasoup/types';
import type { ServerPermission } from '../src/permissions';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let worker: Worker;
type Member = Awaited<ReturnType<TestServer['member']>>;
before(async () => {
  s = await startServer();
  worker = await (require('../src/mediasoup') as typeof import('../src/mediasoup')).createWorker();
});
after(() => worker?.close());

const opus = { mimeType: 'audio/opus', payloadType: 100, clockRate: 48000, channels: 2, parameters: {}, rtcpFeedback: [] };
const rtpParameters = (ssrc: number) => ({ codecs: [opus], encodings: [{ ssrc }], rtcp: { cname: `c${ssrc}` } });
const peerOf = (c: Member, id: string) => s.rooms.get(id)!.peers.get(c.id)!;
/** Whom the server really sends this whisper to. */
const hears = (c: Member, id: string, consumerId: string) => {
  const consumer = listeners.get(`${id} ${c.id} ${consumerId}`);
  return !!consumer && !consumer.closed && !consumer.paused;
};
const listeners = new Map<string, any>();
let ssrc = 1000;

/** Joins a call with real transports, as a client does. */
async function enter(c: Member, id: string, version: number | undefined = 2) {
  await c.send('join_voice_channel', { channel_id: id, voice_version: version });
  const { rtpCapabilities } = c.last('voice_channel_joined');
  await c.send('create_webrtc_transport', { channel_id: id, direction: 'send' });
  const send = c.last('webrtc_transport_created').transportOptions.id;
  await c.send('create_webrtc_transport', { channel_id: id, direction: 'recv', rtpCapabilities });
  const recv = c.last('webrtc_transport_created').transportOptions.id;
  peerOf(c, id).transports.get(recv)!.observer.on('newconsumer', (consumer) => listeners.set(`${id} ${c.id} ${consumer.id}`, consumer));
  return { send, recv, rtpCapabilities };
}

async function whisper(c: Member, id: string, transport: string, to: object) {
  await c.send('voice_whisper_start', { channel_id: id, ...to });
  await c.send('voice_whisper_produce', { channel_id: id, transport_id: transport, rtpParameters: rtpParameters(ssrc++), request_id: 'r' });
}
const ready = async (c: Member, id: string) => {
  const consumer = c.last('voice_whisper_consumer');
  assert.ok(consumer, 'the server connected this listener');
  await c.send('voice_whisper_ready', { channel_id: id, consumer_id: consumer.consumer_id });
  return consumer.consumer_id as string;
};
const setOverride = (target: string, subject: string, allow: ServerPermission[], deny: ServerPermission[]) =>
  s.models.setPermissionOverride({ target_type: 'channel', target_id: target, subject_type: 'member', subject_id: subject, allow, deny });
const settled = () => (require('../src/ws/features/accessSync') as typeof import('../src/ws/features/accessSync')).syncAccess();

/** What the server does on its own, after the answer to a message. */
const eventually = async (check: () => unknown) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(check());
};

test('a whisper reaches only those it is for, across channels', async () => {
  const [speaker, neighbour, friend, bystander, old] = [await s.member('Speaker'), await s.member('Neighbour'), await s.member('Friend'), await s.member('Bystander'), await s.member('Old')];
  const [a, b] = [(await s.channel('voice')).id, (await s.channel('voice')).id];
  const own = await enter(speaker, a);
  const near = await enter(neighbour, a);
  await enter(friend, b);
  const far = await enter(bystander, b);
  await enter(old, b, 0);
  await speaker.send('produce', { channel_id: a, transport_id: own.send, kind: 'audio', source: 'mic', rtpParameters: rtpParameters(ssrc++) });
  const mic = [...peerOf(speaker, a).producers.values()][0];

  await whisper(speaker, a, own.send, { user_ids: [friend.id] });
  assert.equal(mic.paused, true, 'the call does not hear the normal microphone meanwhile');
  assert.equal(speaker.last('voice_whisper_reached').count, 1);
  assert.deepEqual(friend.last('voice_whisper_state').user.username, 'Speaker');
  const consumer = await ready(friend, b);
  assert.equal(hears(friend, b, consumer), true);

  for (const c of [neighbour, bystander, old]) {
    assert.ok(!c.messages.some(({ type }) => type.startsWith('voice_whisper')), 'nobody else learns of it');
  }
  for (const [c, id, { recv, rtpCapabilities }, producerId] of [
    [neighbour, a, near, speaker.last('produced').id], [bystander, b, far, friend.last('voice_whisper_consumer').producer_id]
  ] as const) {
    assert.ok(s.rooms.get(id)!.router.canConsume({ producerId, rtpCapabilities }));
    c.clear();
    await c.send('get_producers', { channel_id: id });
    assert.ok(!JSON.stringify(c.messages).includes(producerId));
    await c.send('consume', { channel_id: id, transport_id: recv, producer_id: producerId, rtpCapabilities });
    assert.equal(c.last('consumed'), undefined, 'and nobody can ask for it');
    assert.ok(c.last('webrtc_error'));
  }

  await speaker.send('voice_whisper_stop', { channel_id: a });
  assert.equal(hears(friend, b, consumer), false);
  assert.equal(friend.last('voice_whisper_state').active, false);
  assert.equal(mic.paused, false);

  // The next one goes to somebody else, with the same stream.
  await speaker.send('voice_whisper_start', { channel_id: a, channel_ids: [a] });
  assert.equal(hears(friend, b, consumer), false);
  const second = await ready(neighbour, a);
  assert.equal(hears(neighbour, a, second), true);
  await speaker.send('voice_whisper_stop', { channel_id: a });
  await speaker.send('voice_whisper_start', { channel_id: a, channel_ids: [b] });
  assert.equal(hears(friend, b, consumer), true, 'a known listener is back at once');
  assert.equal(hears(neighbour, a, second), false);
  assert.equal(speaker.last('voice_whisper_reached').count, 2);
  assert.ok(!old.messages.some(({ type }) => type.startsWith('voice_whisper')));

  // Somebody who joins meanwhile hears it too.
  const late = await s.member('Late');
  await enter(late, b);
  await eventually(() => late.last('voice_whisper_consumer'));

  await speaker.send('leave_voice_channel', { channel_id: a });
  await eventually(() => friend.last('voice_whisper_ended'));
  assert.equal(friend.last('voice_whisper_ended').user_id, speaker.id);
  for (const c of [speaker, neighbour, friend, bystander, old, late]) c.leave();
});

test('whispering needs rights and respects mutes, blocks and hidden channels', async () => {
  const [speaker, friend, moderator] = [await s.member('Speaker2'), await s.member('Friend2'), await s.member('Moderator')];
  await s.grant(moderator.id, ['mute_members', 'deafen_members']);
  const [a, b] = [(await s.channel('voice')).id, (await s.channel('voice')).id];
  const own = await enter(speaker, a);
  await enter(friend, b);
  await enter(moderator, a);
  const to = { user_ids: [friend.id] };
  const start = () => speaker.send('voice_whisper_start', { channel_id: a, ...to });
  const stop = () => speaker.send('voice_whisper_stop', { channel_id: a });
  await whisper(speaker, a, own.send, to);
  const consumer = await ready(friend, b);
  const heard = () => hears(friend, b, consumer);
  assert.equal(heard(), true);

  // Blocking ends it at once, and lasts.
  await friend.send('voice_whisper_block', { user_id: speaker.id, blocked: true });
  assert.equal(heard(), false);
  assert.deepEqual(friend.last('voice_whisper_blocks').user_ids, [speaker.id]);
  await stop(); await start();
  assert.equal(heard(), false);
  assert.equal(speaker.last('voice_whisper_reached').count, 0);
  await friend.send('voice_whisper_block', { user_id: speaker.id, blocked: false });
  assert.equal(heard(), true);
  for (const user_id of ['nobody', 5, null, friend.id]) {
    friend.clear();
    await friend.send('voice_whisper_block', { user_id, blocked: true });
    assert.equal(friend.last('error').message, 'User not found');
  }

  const restrict = (user_id: string, channel_id: string, kind: string, active: boolean) => moderator.send('voice_restrict_member', { channel_id, user_id, kind, active });
  await restrict(speaker.id, a, 'mute', true);
  assert.equal(heard(), false);
  await stop(); await start();
  assert.equal(speaker.last('voice_whisper_refused').message, 'You are muted by a moderator');
  assert.equal(heard(), false);
  await restrict(speaker.id, a, 'mute', false);
  await stop(); await start();
  assert.equal(heard(), true);
  await restrict(friend.id, b, 'deafen', true);
  assert.equal(heard(), false);
  await restrict(friend.id, b, 'deafen', false);
  assert.equal(heard(), true);

  await setOverride(a, speaker.id, [], ['whisper']);
  await settled();
  assert.equal(heard(), false, 'losing the right ends it');
  await stop(); await start();
  assert.equal(speaker.last('voice_whisper_refused').message, 'You cannot whisper in this channel');
  await setOverride(a, speaker.id, [], []);
  await setOverride(b, speaker.id, [], ['view_channel']);
  await settled();
  await stop(); await start();
  assert.equal(speaker.last('voice_whisper_reached').count, 0, 'like somebody who is not there');
  assert.equal(heard(), false);

  // Nonsense changes nothing.
  for (const payload of [null, {}, { channel_id: 5 }, { channel_id: a, user_ids: 'x', channel_ids: { a: 1 } }, { channel_id: b, user_ids: [friend.id] }]) {
    await speaker.send('voice_whisper_start', payload);
    await speaker.send('voice_whisper_produce', payload);
    await speaker.send('voice_whisper_ready', payload);
  }
  assert.equal(heard(), false);
  for (const c of [speaker, friend, moderator]) c.leave();
  await settled();
});
