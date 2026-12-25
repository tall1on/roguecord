import type { AccessSnapshot } from '../../access';
import { createAttemptLimit } from '../../attemptLimit';
import { type Room, rooms } from '../../mediasoup';
import { checkVoicePassword, type Channel } from '../../models';
import type { ClientConnection } from '../connectionManager';

export const MAX_PASSWORD_LENGTH = 128;

export type JoinRefusal = {
  reason: 'no_access' | 'not_found' | 'full' | 'password' | 'wrong_password' | 'too_many_attempts';
  message: string;
};

/** Tells a client that it did not get into the call. Older ones only leave their call on the last of these messages. */
export function refuseJoin(client: ClientConnection, channelId: string, refusal: JoinRefusal, version: number | undefined): void {
  const send = (type: string, payload: object) => client.ws.send(JSON.stringify({ type, payload }));
  if (version) return send('voice_join_refused', { channel_id: channelId, ...refusal });
  send('error', { message: refusal.message });
  send('voice_session_taken_over', { channel_id: channelId, reason: refusal.reason });
}

/** Channels about to be deleted because nobody is in them. Nobody gets in anymore. */
export const closingChannels = new Set<string>();

// --- People who were moved ---

const MOVE_VALID_MS = 60_000;
const moves = new Map<string, { channelId: string; expires: number }>();

/** Lets somebody into a channel they could not join themselves. It ends when they go anywhere else. */
export const allowMove = (userId: string, channelId: string): void => {
  moves.set(userId, { channelId, expires: Date.now() + MOVE_VALID_MS });
};

export const wasMovedTo = (userId: string, channelId: string): boolean => {
  if (rooms.get(channelId)?.peers.get(userId)?.wasMoved) return true;
  const move = moves.get(userId);
  if (move && move.expires < Date.now()) moves.delete(userId);
  return !!move && move.channelId === channelId && move.expires >= Date.now();
};

export const endMove = (userId: string): void => { moves.delete(userId); };

// --- Passwords ---

const memberAttempts = createAttemptLimit({ max: 5, windowMs: 5 * 60_000 });
/** People at one address can share it, so it gets a few more. */
const addressAttempts = createAttemptLimit({ max: 20, windowMs: 5 * 60_000 });

/** Checks a password if this member needs one. Returns why they cannot join, or null. */
export async function checkJoinPassword(client: ClientConnection, access: AccessSnapshot, channel: Channel, password: unknown): Promise<JoinRefusal | null> {
  const { userId } = client;
  if (!channel.has_password || !userId) return null;
  if (access.can(userId, channel.id, 'manage_channels') || access.can(userId, channel.id, 'bypass_voice_limits')
    || wasMovedTo(userId, channel.id)) return null;
  if (typeof password !== 'string' || !password) return { reason: 'password', message: 'This channel needs a password' };

  // An unknown address counts for nobody else.
  if (!memberAttempts.start(userId) || (client.ipAddress && !addressAttempts.start(client.ipAddress))) {
    return { reason: 'too_many_attempts', message: 'Too many wrong passwords. Try again in a few minutes' };
  }
  if (password.length > MAX_PASSWORD_LENGTH || !(await checkVoicePassword(channel.id, password))) {
    return { reason: 'wrong_password', message: 'Wrong password' };
  }
  memberAttempts.succeed(userId);
  if (client.ipAddress) addressAttempts.succeed(client.ipAddress);
  return null;
}

/** Whether a member may be in this channel now. Null if so. */
export function joinProblem(access: AccessSnapshot, userId: string, channelId: string): JoinRefusal | null {
  const type = access.channel(channelId)?.type;
  if ((type !== 'voice' && type !== 'drive') || closingChannels.has(channelId) || !access.can(userId, channelId, 'view_channel')) {
    return { reason: 'not_found', message: 'Voice or drive channel not found' };
  }
  if (!access.can(userId, channelId, 'connect') && !wasMovedTo(userId, channelId)) {
    return { reason: 'no_access', message: 'You cannot join this channel' };
  }
  return null;
}

/** Whether there is a place for this member. Call it right before they get in. */
export function hasPlaceIn(access: AccessSnapshot, room: Room, userId: string): boolean {
  const limit = access.channel(room.id)?.user_limit ?? 0;
  const others = room.peers.size - (room.peers.has(userId) ? 1 : 0);
  return !limit || others < limit
    || access.can(userId, room.id, 'bypass_voice_limits')
    || access.can(userId, room.id, 'move_members')
    || wasMovedTo(userId, room.id);
}
