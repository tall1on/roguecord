import { rooms } from '../../mediasoup';
import { getChannelById } from '../../models';
import type { ClientConnection } from '../connectionManager';
import { driveParticipants } from '../drive';
import { normalizeMediaSource } from './voiceRooms';

const mediaTypes = new Set(['create_webrtc_transport', 'connect_webrtc_transport', 'media_offer', 'media_subscription', 'produce', 'close_producer',
  'consume', 'close_consumer', 'pause_consumer', 'resume_consumer', 'set_preferred_layers', 'update_producer_simulcast', 'get_producers']);

/** Media signaling is for people in the call. Answers the client and returns false for everybody else. */
export async function mayUseMedia(client: ClientConnection, type: string, payload: any): Promise<boolean> {
  if (!mediaTypes.has(type)) return true;
  const requestId = typeof payload?.request_id === 'string' ? payload.request_id : undefined;
  const channelId = payload?.channel_id;
  const room = rooms.get(channelId);
  const channel = !room?.type && typeof channelId === 'string' ? await getChannelById(channelId) : undefined;
  const isDrive = room?.type === 'drive' || channel?.type === 'drive';
  if (!isDrive && !room && channel?.type !== 'voice') return true;

  const sendError = (message: string) => client.ws.send(JSON.stringify({ type: 'error', payload: { message, request_id: requestId || null } }));
  const sendMediaError = (message: string) => client.ws.send(JSON.stringify({
    type: 'webrtc_error',
    payload: {
      channel_id: channelId ?? null,
      stage: type === 'consume' ? 'consume' : 'produce',
      producer_id: payload?.producer_id ?? null,
      source: payload?.source ?? null,
      kind: payload?.kind ?? null,
      request_id: payload?.request_id ?? null,
      message
    }
  }));

  const peer = client.userId ? room?.peers.get(client.userId) : undefined;
  const active = !!client.userId
    && client.ws.readyState === 1
    && !!room
    && !!peer
    && (!peer.ownerClient || peer.ownerClient === client)
    && (!isDrive || (typeof channelId === 'string' && driveParticipants.owns(channelId, client)));
  if (!active) {
    const message = isDrive ? 'Join the drive channel before media signaling' : 'Join the voice channel before media signaling';
    if (type === 'produce' || type === 'consume') {
      sendMediaError(message);
      if (isDrive) sendError(message);
    } else sendError(message);
    return false;
  }
  if (isDrive && type === 'produce' && ['screen', 'screen-audio'].includes(normalizeMediaSource(payload?.source, payload?.kind))) {
    const message = 'Screen sharing is not allowed in drive channels';
    sendMediaError(message);
    sendError(message);
    return false;
  }
  return true;
}
