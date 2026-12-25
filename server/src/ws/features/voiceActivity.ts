import type { AudioLevelObserver } from 'mediasoup/types';
import type { HandlerMap } from '../registry';
import { getAccess, currentAccess } from '../../access';
import { recordAudit } from '../../audit';
import { type Room, rooms } from '../../mediasoup';
import { type Channel, setAfkChannel } from '../../models';
import type { ClientConnection } from '../connectionManager';
import { requireServerPermission } from '../shared/permissionContext';
import { refreshPriority, updateMicrophone } from '../shared/voiceState';
import { syncAccess } from './accessSync';
import { moveToChannel } from './voiceModeration';
import { findOwnPeer } from './voiceWhisper';

const MAX_AFK_MINUTES = 60;
const CHECK_INTERVAL_MS = 10_000;
/** Louder than an open microphone in a quiet room, in dBov. */
const SPEECH_DBOV = -50;

// --- What people in a call do ---

const handleTalking = async (client: ClientConnection, payload: any) => {
  const own = findOwnPeer(client, payload);
  if (!own) return;
  own.peer.isTalking = payload.talking === true;
  own.peer.lastActiveAt = Date.now();
  await updateMicrophone(own.room, own.peer);
};

const handlePriority = async (client: ClientConnection, payload: any) => {
  const own = findOwnPeer(client, payload);
  if (!own) return;
  refreshPriority(await getAccess(), own.room, own.peer, payload.active === true);
};

/** The client noticed that somebody uses the app. */
const handleActivity = (client: ClientConnection, payload: any) => {
  const own = findOwnPeer(client, payload);
  if (own) own.peer.lastActiveAt = Date.now();
};

// --- The AFK channel ---

const sendError = (client: ClientConnection, message: string) => client.ws.send(JSON.stringify({ type: 'error', payload: { message } }));

const handleUpdateAfk = async (client: ClientConnection, payload: any) => {
  const context = await requireServerPermission(client, 'manage_server_settings', 'Insufficient permissions to update server settings');
  if (!context || !client.userId) return;
  const access = await getAccess();
  const minutes = Number(payload?.minutes);
  let channel: Channel | undefined;
  if (payload?.channel_id != null) {
    channel = typeof payload.channel_id === 'string' && access.can(client.userId, payload.channel_id, 'view_channel')
      ? access.channel(payload.channel_id) : undefined;
    if (channel?.type !== 'voice') return sendError(client, 'Voice channel not found');
    if (channel.temporary_owner_id) return sendError(client, 'A temporary channel cannot be the AFK channel');
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_AFK_MINUTES) return sendError(client, `The time has to be 1 to ${MAX_AFK_MINUTES} minutes`);
  }
  const before = access.channels.find(({ afk_minutes }) => afk_minutes != null);
  await setAfkChannel(channel?.id ?? null, minutes);
  // Nobody is moved right away because of the time before this was turned on.
  if (!before) for (const room of rooms.values()) for (const peer of room.peers.values()) peer.lastActiveAt = Date.now();
  await syncAccess();
  client.ws.send(JSON.stringify({ type: 'voice_afk_updated', payload: { channel_id: channel?.id ?? null, minutes: channel ? minutes : null } }));
  await recordAudit({
    actorId: client.userId, action: 'server.update', targetType: 'server', targetId: context.serverId,
    details: { afk_channel: [before?.name ?? null, channel?.name ?? null], afk_minutes: [before?.afk_minutes ?? null, channel ? minutes : null] }
  });
};

const observers = new WeakMap<Room, Promise<AudioLevelObserver>>();
const observed = new WeakSet<object>();

/** Notes who speaks, also for clients that send nothing about activity. */
async function listenForSpeech(room: Room) {
  // Rooms in tests have no real router.
  if (typeof room.router.createAudioLevelObserver !== 'function') return;
  let pending = observers.get(room);
  if (!pending) {
    observers.set(room, pending = room.router.createAudioLevelObserver({ maxEntries: 100, threshold: SPEECH_DBOV, interval: 2000 }));
    pending.catch(() => observers.delete(room));
    (await pending).on('volumes', (volumes) => {
      for (const { producer } of volumes) {
        const peer = room.peers.get(String(producer.appData.userId));
        if (peer) peer.lastActiveAt = Date.now();
      }
    });
  }
  const observer = await pending;
  for (const peer of room.peers.values()) {
    for (const producer of peer.producers.values()) {
      if (producer.appData?.source !== 'mic' || producer.closed || observed.has(producer)) continue;
      observed.add(producer);
      await observer.addProducer({ producerId: producer.id });
    }
  }
}

/** Moves everybody without a sign of life to the AFK channel. Drive channels are exempt: drivers have their hands full. */
export async function checkAfk(now = Date.now()): Promise<void> {
  const access = currentAccess() ?? await getAccess();
  const afk = access.channels.find(({ afk_minutes, type }) => afk_minutes != null && type === 'voice');
  if (!afk) return;
  for (const room of [...rooms.values()]) {
    if (room.type !== 'voice' || room.id === afk.id) continue;
    await listenForSpeech(room).catch((error) => console.warn('[WebRTC][server] Could not listen for speech', { channel_id: room.id, error }));
    for (const peer of [...room.peers.values()]) {
      // Older clients cannot follow, and would only be thrown out.
      if (!peer.voiceVersion || peer.isWhispering || now - (peer.lastActiveAt ?? now) < afk.afk_minutes! * 60_000) continue;
      // Showing something is being there.
      if ([...peer.offers?.keys() ?? []].some((source) => source !== 'mic')) continue;
      if (access.can(peer.id, afk.id, 'view_channel')) moveToChannel(room, peer, afk.id, 'afk');
    }
  }
}

export const startAfkCheck = (): void => {
  setInterval(() => { checkAfk().catch((error) => console.error('AFK check failed:', error)); }, CHECK_INTERVAL_MS).unref();
};

/** Message types this module answers. */
export const voiceActivityHandlers: HandlerMap = {
  voice_talking: handleTalking,
  voice_priority: handlePriority,
  voice_activity: handleActivity,
  update_voice_afk: handleUpdateAfk
};
