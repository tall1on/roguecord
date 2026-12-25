import { type Peer, type Room, rooms } from '../../mediasoup';
import type { ServerPermission } from '../../permissions';
import { logVoiceCallEnded } from '../../voice/callTimer';
import { clearVoiceChannelStats } from '../../voiceAnalytics';
import type { ClientConnection } from '../connectionManager';
import { driveParticipants } from '../drive';
import { broadcastToChannel } from './channelAccess';

export type MediaSource = 'mic' | 'screen' | 'screen-audio' | 'camera';

// Screen-share audio is a distinct track from the screen-share video so clients can consume,
// route and volume-control each independently. Legacy clients label screen audio as "screen";
// normalize those (and unknown/omitted sources) here so every consumer sees one stable value.
export const normalizeMediaSource = (source: unknown, kind?: unknown): MediaSource => {
  if (source === 'screen' && kind === 'audio') return 'screen-audio';
  if (source === 'mic' || source === 'screen' || source === 'screen-audio' || source === 'camera') {
    return source;
  }
  return kind === 'audio' ? 'mic' : 'camera';
};

/** What a member needs to send this. */
export const mediaPermission = (source: MediaSource): ServerPermission =>
  source === 'mic' ? 'speak' : source === 'camera' ? 'stream_video' : 'share_screen';

export const closeRouterSafely = (room: Room) => {
  try {
    room.router.close();
  } catch (error) {
    console.warn('[WebRTC][server] Failed to close room router', { roomId: room.id, error });
  }
};

export const isRoomPeerOwned = (room: Room, client: ClientConnection, peer: Peer): boolean => {
  if (!client.userId || client.ws.readyState !== 1) return false;
  if (rooms.get(room.id) !== room) return false;
  if (room.peers.get(client.userId) !== peer) return false;
  if (peer.ownerClient && peer.ownerClient !== client) return false;
  if (room.type === 'drive' && !driveParticipants.owns(room.id, client)) return false;
  return true;
};

export const clientOwnsAnyRoom = (client: ClientConnection): boolean => {
  if (!client.userId) return false;
  for (const room of rooms.values()) {
    const peer = room.peers.get(client.userId);
    if (peer && (!peer.ownerClient || peer.ownerClient === client)) return true;
  }
  return false;
};

const pendingRoomJoins = new Map<string, number>();

export const beginPendingRoomJoin = (channelId: string) => {
  pendingRoomJoins.set(channelId, (pendingRoomJoins.get(channelId) || 0) + 1);
};

export const endPendingRoomJoin = (channelId: string) => {
  const next = (pendingRoomJoins.get(channelId) || 0) - 1;
  if (next > 0) pendingRoomJoins.set(channelId, next);
  else pendingRoomJoins.delete(channelId);
};

export const getPendingRoomJoinCount = (channelId: string): number => pendingRoomJoins.get(channelId) || 0;

let callEnded: ((channelId: string) => void) | null = null;
/** Runs when the last person has left. There is one listener: the one that deletes temporary channels. */
export const onCallEnded = (listener: (channelId: string) => void) => { callEnded = listener; };

export const cleanupRoomIfEmpty = (channelId: string, room: Room): boolean => {
  if (rooms.get(channelId) !== room) return false;
  if (room.peers.size !== 0 || getPendingRoomJoinCount(channelId) !== 0) return false;
  logVoiceCallEnded(channelId, room);
  closeRouterSafely(room);
  if (rooms.get(channelId) === room) rooms.delete(channelId);
  clearVoiceChannelStats(channelId);
  void broadcastToChannel(channelId, {
    type: 'voice_call_ended',
    payload: { channel_id: channelId }
  });
  callEnded?.(channelId);
  return true;
};
