import type { Consumer } from 'mediasoup/types';
import { getAccess, type AccessSnapshot } from '../../access';
import type { Peer, Room } from '../../mediasoup';
import { db } from '../../db';
import type { VoiceRestriction, VoiceRestrictionKind } from '../../models';
import { broadcastToChannel } from './channelAccess';
import { normalizeMediaSource } from './voiceRooms';

/** What clients and server can do together: 2 has moves, refusals with a reason, whispering and priority speakers. */
export const VOICE_VERSION = 2;

/** What others see about somebody in a call. */
export const voiceState = (peer: Peer) => ({
  isMuted: peer.isMuted,
  isDeafened: peer.isDeafened,
  isServerMuted: !!peer.isServerMuted,
  isServerDeafened: !!peer.isServerDeafened
});

export const broadcastVoiceState = (room: Room, peer: Peer) => broadcastToChannel(room.id, {
  type: 'voice_state_updated', payload: { channel_id: room.id, user_id: peer.id, ...voiceState(peer) }
});

// --- Muted and deafened by others ---

// All of them are kept in memory, so that somebody joining cannot slip through while a query runs.
let restrictions: VoiceRestriction[] = [];
let loaded: Promise<void> | null = null;

export const loadVoiceRestrictions = (): Promise<void> => loaded ??= db
  .all<VoiceRestriction>('SELECT user_id, channel_id, kind FROM voice_restrictions')
  .then((rows) => { restrictions = rows; }, (error) => { loaded = null; throw error; });

const sameRestriction = (a: VoiceRestriction, b: VoiceRestriction) => a.user_id === b.user_id && a.channel_id === b.channel_id && a.kind === b.kind;

export function rememberRestriction(restriction: VoiceRestriction, active: boolean): void {
  restrictions = restrictions.filter((entry) => !sameRestriction(entry, restriction));
  if (active) restrictions.push(restriction);
}

/** Restrictions that count in this channel: its own and those for the whole server. */
export const restrictionsIn = (userId: string, channelId: string, kind: VoiceRestrictionKind): VoiceRestriction[] =>
  restrictions.filter((entry) => entry.user_id === userId && entry.kind === kind && (!entry.channel_id || entry.channel_id === channelId));

export function applyRestrictions(room: Room, peer: Peer): void {
  peer.isServerMuted = restrictionsIn(peer.id, room.id, 'mute').length > 0;
  peer.isServerDeafened = restrictionsIn(peer.id, room.id, 'deafen').length > 0;
}

// --- What is really sent and heard ---

const queues = new WeakMap<Peer, Promise<void>>();

/** Pausing and resuming take a moment, so that changes for one person have to happen one after the other. */
function inOrder(peer: Peer, task: () => Promise<void>): Promise<void> {
  const next = (queues.get(peer) ?? Promise.resolve()).catch(() => {}).then(task);
  queues.set(peer, next);
  return next;
}

/** Whether this person may be heard in the channel at all, whatever they do. */
export const maySpeakIn = (access: AccessSnapshot, room: Room, peer: Peer): boolean => !peer.isServerMuted
  && access.can(peer.id, room.id, 'speak')
  && access.channel(room.id)?.afk_minutes == null;

function isSilent(access: AccessSnapshot, room: Room, peer: Peer, source: string): boolean {
  // Somebody muted by others could otherwise talk through the sound of a shared screen.
  if (source === 'screen-audio') return !!peer.isServerMuted;
  return !!peer.isMuted || !!peer.isDeafened || !!peer.isWhispering || !maySpeakIn(access, room, peer)
    // Older clients cannot tell whether they use push to talk, and would never be heard again.
    || (!!peer.voiceVersion && !peer.isTalking && !access.can(peer.id, room.id, 'use_voice_activity'));
}

/** Pauses the microphone of somebody who should not be heard, and resumes it when nothing speaks against it. */
export const updateMicrophone = (room: Room, peer: Peer): Promise<void> => inOrder(peer, async () => {
  for (const producer of [...peer.producers.values()]) {
    // Pausing screen/camera producers causes remote video frame freeze/black screen.
    const source = normalizeMediaSource(producer.appData?.source, producer.kind);
    if (producer.closed || (source !== 'mic' && source !== 'screen-audio')) continue;
    if (isSilent(await getAccess(), room, peer, source)) {
      if (producer.paused !== true && typeof producer.pause === 'function') await producer.pause();
    } else if (producer.paused !== false && typeof producer.resume === 'function') await producer.resume();
  }
});

/** Others are quieter while a priority speaker talks. Without a new value this only ends what is not allowed anymore. */
export function refreshPriority(access: AccessSnapshot, room: Room, peer: Peer, wanted = !!peer.isPriority): void {
  const active = wanted && !peer.isMuted && !peer.isDeafened && maySpeakIn(access, room, peer) && access.can(peer.id, room.id, 'priority_speaker');
  if (active === !!peer.isPriority) return;
  peer.isPriority = active;
  void broadcastToChannel(room.id, { type: 'voice_priority_changed', payload: { channel_id: room.id, user_id: peer.id, active } });
}

/** Sound that would play if its listener were not deafened by others. */
const withheld = new WeakSet<Consumer>();

/** Starts or stops sending to a listener. Sound for somebody deafened by others waits until that ends. */
export const setConsumerActive = (peer: Peer, consumer: Consumer, active: boolean): Promise<void> => inOrder(peer, async () => {
  if (active && consumer.kind === 'audio' && peer.isServerDeafened) {
    withheld.add(consumer);
    return;
  }
  withheld.delete(consumer);
  if (active) await consumer.resume();
  else await consumer.pause();
});

/** Applies being deafened by others to everything somebody listens to. */
export const updateHearing = (peer: Peer): Promise<void> => inOrder(peer, async () => {
  for (const consumer of [...peer.consumers.values()]) {
    if (consumer.kind !== 'audio' || consumer.closed) continue;
    if (!peer.isServerDeafened) {
      if (withheld.delete(consumer)) await consumer.resume();
    } else if (!consumer.paused) {
      withheld.add(consumer);
      await consumer.pause();
    }
  }
});
