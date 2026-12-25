import type { Consumer, Producer } from 'mediasoup/types';
import type { HandlerMap } from '../registry';
import { getAccess, type AccessSnapshot } from '../../access';
import { type Peer, type Room, rooms } from '../../mediasoup';
import { getUserById, getWhisperBlocks, setWhisperBlock } from '../../models';
import type { ClientConnection } from '../connectionManager';
import { getResolvedUser } from '../shared/members';
import { isRoomPeerOwned } from '../shared/voiceRooms';
import { maySpeakIn, updateMicrophone } from '../shared/voiceState';

const MAX_TARGETS = 50;

type Listener = { room: Room; consumer: Consumer; /** The client can play it. */ ready: boolean; hearing: boolean };

/**
 * One person's whispering. Its sound is a producer of its own, which is not among the producers of the call: nobody
 * is told about it, nobody can ask for it, and only the server connects it to those it is meant for.
 */
type Whisper = {
  room: Room;
  peer: Peer;
  active: boolean;
  producer: Producer | null;
  userIds: Set<string>;
  channelIds: Set<string>;
  /** They stay connected and silent between two whispers, so that the next one starts right away. */
  listeners: Map<Peer, Listener>;
  /** Ids of the producer in the routers of other calls, by router and producer. */
  pipes: Map<string, Promise<string>>;
  queue: Promise<void>;
};

const whispers = new Map<Peer, Whisper>();
const blocks = new Map<string, Promise<Set<string>>>();

const blockedBy = (userId: string): Promise<Set<string>> => {
  let list = blocks.get(userId);
  if (!list) {
    blocks.set(userId, list = getWhisperBlocks(userId).then((ids) => new Set(ids)));
    list.catch(() => blocks.delete(userId));
  }
  return list;
};

const sendTo = (client: ClientConnection | undefined, type: string, payload: object) => {
  if (client?.ws.readyState === 1) client.ws.send(JSON.stringify({ type, payload }));
};

const isInCall = (room: Room, peer: Peer) => rooms.get(room.id) === room && room.peers.get(peer.id) === peer;

const whisperProblem = (access: AccessSnapshot, room: Room, peer: Peer): string | null => {
  if (!access.can(peer.id, room.id, 'whisper')) return 'You cannot whisper in this channel';
  if (!maySpeakIn(access, room, peer)) return peer.isServerMuted ? 'You are muted by a moderator' : 'You cannot speak in this channel';
  if (peer.isMuted || peer.isDeafened) return 'Unmute your microphone to whisper';
  return null;
};

/** Who hears a whisper. People and channels the speaker cannot see count as absent. */
async function findListeners(access: AccessSnapshot, whisper: Whisper): Promise<Map<Peer, Room>> {
  const found = new Map<Peer, Room>();
  for (const room of rooms.values()) {
    if (!access.can(whisper.peer.id, room.id, 'whisper')) continue;
    for (const peer of room.peers.values()) {
      if (peer.id === whisper.peer.id || !peer.voiceVersion || peer.isDeafened || peer.isServerDeafened) continue;
      if (whisper.channelIds.has(room.id) || whisper.userIds.has(peer.id)) found.set(peer, room);
    }
  }
  for (const peer of [...found.keys()]) if ((await blockedBy(peer.id)).has(whisper.peer.id)) found.delete(peer);
  return found;
}

async function connectListener(whisper: Whisper, producer: Producer, peer: Peer, room: Room): Promise<Listener | null> {
  const transportId = [...peer.transportDirections].filter(([, direction]) => direction === 'recv').at(-1)?.[0];
  const transport = transportId ? peer.transports.get(transportId) : undefined;
  // Older clients never said what they can receive, and could not play a stream they did not ask for.
  if (!transport || !peer.rtpCapabilities) return null;
  let producerId = producer.id;
  if (room !== whisper.room) {
    const id = `${room.router.id} ${producer.id}`;
    let pipe = whisper.pipes.get(id);
    if (!pipe) {
      whisper.pipes.set(id, pipe = whisper.room.router.pipeToRouter({
        // All routers run in one worker, where an id can be used once.
        producerId, router: room.router, keepId: false
      }).then(({ pipeProducer }) => {
        pipeProducer!.observer.on('close', () => whisper.pipes.delete(id));
        return pipeProducer!.id;
      }));
      pipe.catch(() => whisper.pipes.delete(id));
    }
    producerId = await pipe;
  }
  if (!room.router.canConsume({ producerId, rtpCapabilities: peer.rtpCapabilities })) return null;
  const consumer = await transport.consume({ producerId, rtpCapabilities: peer.rtpCapabilities, paused: true });
  if (!isInCall(room, peer) || producer.closed) {
    consumer.close();
    return null;
  }
  const listener: Listener = { room, consumer, ready: false, hearing: false };
  consumer.observer.on('close', () => {
    if (whisper.listeners.get(peer) !== listener) return;
    whisper.listeners.delete(peer);
    sendTo(peer.ownerClient, 'voice_whisper_ended', { channel_id: room.id, user_id: whisper.peer.id, consumer_id: consumer.id });
  });
  sendTo(peer.ownerClient, 'voice_whisper_consumer', {
    channel_id: room.id, transport_id: transport.id, consumer_id: consumer.id, producer_id: producerId,
    user_id: whisper.peer.id, rtpParameters: consumer.rtpParameters
  });
  return listener;
}

async function announce(whisper: Whisper, peer: Peer, listener: Listener, active: boolean) {
  if (listener.hearing === active) return;
  listener.hearing = active;
  const user = active ? await getResolvedUser(whisper.peer.id) : null;
  if (listener.hearing !== active) return;
  sendTo(peer.ownerClient, 'voice_whisper_state', {
    channel_id: listener.room.id, user_id: whisper.peer.id, active,
    ...(user ? { user: { id: user.id, username: user.username, avatar_url: user.avatar_url } } : {})
  });
}

/** Connects a whisper to exactly those who should hear it now. */
const update = (whisper: Whisper): Promise<void> => {
  whisper.queue = whisper.queue.then(async () => {
    const { producer, peer: speaker } = whisper;
    const access = await getAccess();
    const allowed = () => whisper.active && whisper.producer === producer && !!producer && !producer.closed
      && isInCall(whisper.room, speaker) && !whisperProblem(access, whisper.room, speaker);
    const wanted = allowed() ? await findListeners(access, whisper) : new Map<Peer, Room>();
    for (const [peer, listener] of [...whisper.listeners]) {
      if (wanted.has(peer) || listener.consumer.closed) continue;
      if (!listener.consumer.paused) await listener.consumer.pause();
      await announce(whisper, peer, listener, false);
    }
    await Promise.all([...wanted].map(async ([peer, room]) => {
      try {
        let listener = whisper.listeners.get(peer);
        if (!listener) {
          const created = await connectListener(whisper, producer!, peer, room);
          if (!created) return;
          whisper.listeners.set(peer, listener = created);
        }
        if (!allowed()) return;
        await announce(whisper, peer, listener, true);
        if (listener.ready && listener.consumer.paused && allowed()) await listener.consumer.resume();
      } catch (error) {
        console.warn('[WebRTC][server][whisper] Could not reach a listener', { channel_id: room.id, userId: peer.id, error });
      }
    }));
    if (whisper.active && producer) sendTo(speaker.ownerClient, 'voice_whisper_reached', {
      channel_id: whisper.room.id, count: [...whisper.listeners.values()].filter(({ hearing }) => hearing).length
    });
  }).catch((error) => console.error('[WebRTC][server][whisper] Update failed', error));
  return whisper.queue;
};

/** Call after anything that can change who may whisper to whom. */
export const refreshWhispers = async (): Promise<void> => {
  await Promise.all([...whispers.values()].filter(({ active }) => active).map(update));
};

/** Ends the whispering of somebody who leaves. */
export function stopWhisper(peer: Peer): void {
  const whisper = whispers.get(peer);
  peer.isWhispering = false;
  if (!whisper) return;
  whispers.delete(peer);
  whisper.active = false;
  whisper.producer?.close();
}

/** The person behind a message, if they are in this call with this connection. */
export function findOwnPeer(client: ClientConnection, payload: any): { room: Room; peer: Peer } | null {
  const room = typeof payload?.channel_id === 'string' ? rooms.get(payload.channel_id) : undefined;
  const peer = client.userId ? room?.peers.get(client.userId) : undefined;
  return room && peer && isRoomPeerOwned(room, client, peer) ? { room, peer } : null;
}

const readIds = (value: unknown): Set<string> => new Set((Array.isArray(value) ? value : [])
  .filter((id): id is string => typeof id === 'string' && !!id && id.length <= 64).slice(0, MAX_TARGETS));

const handleStart = async (client: ClientConnection, payload: any) => {
  const own = findOwnPeer(client, payload);
  if (!own) return;
  const { room, peer } = own;
  peer.lastActiveAt = Date.now();
  // Even a whisper that is refused must not be heard by the call instead.
  peer.isWhispering = true;
  let whisper = whispers.get(peer);
  if (!whisper) {
    whisper = { room, peer, active: false, producer: null, userIds: new Set(), channelIds: new Set(), listeners: new Map(), pipes: new Map(), queue: Promise.resolve() };
    whispers.set(peer, whisper);
  }
  whisper.userIds = readIds(payload.user_ids);
  whisper.channelIds = readIds(payload.channel_ids);
  whisper.active = true;
  const muted = updateMicrophone(room, peer);
  const problem = whisperProblem(await getAccess(), room, peer);
  if (problem) {
    whisper.active = false;
    sendTo(client, 'voice_whisper_refused', { channel_id: room.id, message: problem });
  }
  await Promise.all([muted, update(whisper)]);
};

const handleStop = async (client: ClientConnection, payload: any) => {
  const own = findOwnPeer(client, payload);
  if (!own) return;
  const { room, peer } = own;
  peer.lastActiveAt = Date.now();
  const whisper = whispers.get(peer);
  peer.isWhispering = false;
  if (whisper) whisper.active = false;
  await Promise.all([updateMicrophone(room, peer), whisper && update(whisper)]);
};

const handleProduce = async (client: ClientConnection, payload: any) => {
  const own = findOwnPeer(client, payload);
  if (!own) return;
  const { room, peer } = own;
  const whisper = whispers.get(peer);
  const request_id = typeof payload.request_id === 'string' ? payload.request_id.slice(0, 100) : null;
  const fail = (message: string) => sendTo(client, 'webrtc_error', {
    channel_id: room.id, stage: 'produce', kind: 'audio', source: 'whisper', request_id, message
  });
  const transport = typeof payload.transport_id === 'string' && peer.transportDirections.get(payload.transport_id) === 'send'
    ? peer.transports.get(payload.transport_id) : undefined;
  if (!whisper || !transport) return fail('Not whispering');
  let producer: Producer;
  try {
    producer = await transport.produce({ kind: 'audio', rtpParameters: payload.rtpParameters, appData: { source: 'whisper', userId: peer.id } });
  } catch (error) {
    return fail((error as Error).message);
  }
  if (whispers.get(peer) !== whisper || !isRoomPeerOwned(room, client, peer)) return producer.close();
  whisper.producer?.close();
  whisper.producer = producer;
  sendTo(client, 'produced', { channel_id: room.id, id: producer.id, source: 'whisper', request_id });
  await update(whisper);
};

const handleReady = async (client: ClientConnection, payload: any) => {
  const own = findOwnPeer(client, payload);
  if (!own) return;
  for (const whisper of whispers.values()) {
    const listener = whisper.listeners.get(own.peer);
    if (!listener || listener.consumer.id !== payload.consumer_id) continue;
    listener.ready = true;
    await update(whisper);
  }
};

const sendBlocks = async (client: ClientConnection) => {
  if (client.userId) sendTo(client, 'voice_whisper_blocks', { user_ids: [...await blockedBy(client.userId)] });
};

const handleBlock = async (client: ClientConnection, payload: any) => {
  const { userId } = client;
  if (!userId) return;
  const blockedId = typeof payload?.user_id === 'string' ? payload.user_id : '';
  const blocked = payload?.blocked === true;
  if (blockedId === userId || (blocked && !(await getUserById(blockedId)))) {
    return sendTo(client, 'error', { message: 'User not found' });
  }
  await setWhisperBlock(userId, blockedId, blocked);
  blocks.delete(userId);
  await sendBlocks(client);
  await refreshWhispers();
};

/** Message types this module answers. */
export const voiceWhisperHandlers: HandlerMap = {
  voice_whisper_start: handleStart,
  voice_whisper_stop: handleStop,
  voice_whisper_produce: handleProduce,
  voice_whisper_ready: handleReady,
  voice_whisper_block: handleBlock,
  get_voice_whisper_blocks: sendBlocks
};
