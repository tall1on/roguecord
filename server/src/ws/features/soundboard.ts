import { getAccess } from '../../access';
import { createAttemptLimit } from '../../attemptLimit';
import { getExpression } from '../../models';
import { expressionUrl } from '../../storage/expressionFiles';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { isId } from '../shared/messageTargets';
import { sendTo } from '../shared/moderation';
import { maySpeakIn } from '../shared/voiceState';
import { findOwnPeer } from './voiceWhisper';

/** Enough to have fun, too little to make a call useless. */
const perMember = createAttemptLimit({ max: 4, windowMs: 5000 });
const perCall = createAttemptLimit({ max: 12, windowMs: 5000 });

/** An answer of its own, because the call can be on another server than the one that is open. */
const refuse = (client: ClientConnection, message: string) => sendTo(client, 'sound_refused', { message });

/** Plays a sound for everybody in the call. The apps load and play the file, so that the call itself carries nothing. */
const handlePlay = async (client: ClientConnection, payload: any) => {
  const own = findOwnPeer(client, payload);
  if (!own) return refuse(client, 'Join the call to play sounds');
  const { room, peer } = own;
  const access = await getAccess();
  if (!access.can(peer.id, room.id, 'use_soundboard')) return refuse(client, 'You cannot play sounds in this channel');
  if (peer.isServerMuted || peer.isServerDeafened) return refuse(client, 'You are muted by a moderator');
  if (!maySpeakIn(access, room, peer)) return refuse(client, 'You cannot speak in this channel');
  const sound = isId(payload.sound_id) ? await getExpression(payload.sound_id) : undefined;
  if (sound?.kind !== 'sound') return refuse(client, 'This sound does not exist any more');
  if (!perMember.start(peer.id) || !perCall.start(room.id)) return refuse(client, 'Wait a moment before you play another sound');
  // They may have left while the sound was looked up.
  if (room.peers.get(peer.id) !== peer) return;

  peer.lastActiveAt = Date.now();
  const played = {
    channel_id: room.id,
    user_id: peer.id,
    sound: { id: sound.id, name: sound.name, emoji: sound.emoji, volume: sound.volume, url: expressionUrl(sound.storage_name) }
  };
  for (const { ownerClient, isServerDeafened } of room.peers.values()) {
    if (ownerClient?.ws.readyState === 1 && !isServerDeafened) sendTo(ownerClient, 'sound_played', played);
  }
};

/** Message types this module answers. */
export const soundboardHandlers: HandlerMap = { play_sound: handlePlay };
