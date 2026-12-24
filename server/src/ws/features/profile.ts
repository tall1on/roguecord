import type { HandlerMap } from '../registry';
import { updateUserPresenceStatus, updateUserProfile } from '../../models';
import { ClientConnection, connectionManager } from '../connectionManager';
import {
  broadcastPresenceUpdate,
  broadcastSerializedUserUpdate,
  buildPresenceUpdatePayload,
  type PresenceStatus,
  sanitizeStatusEmojiForProfile,
  sanitizeStatusTextForProfile
} from '../shared/members';

const VALID_PRESENCE_STATUSES = new Set<PresenceStatus>(['online', 'idle', 'dnd', 'invisible']);

const normalizePresenceStatus = (value: unknown): PresenceStatus | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!VALID_PRESENCE_STATUSES.has(normalized as PresenceStatus)) return null;
  return normalized as PresenceStatus;
};

const handleSetPresence = async (client: ClientConnection, payload: { status?: string }) => {
  if (!client.userId) return;

  const normalizedStatus = normalizePresenceStatus(payload?.status);
  if (!normalizedStatus) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid presence status' } }));
    return;
  }

  await updateUserPresenceStatus(client.userId, normalizedStatus);
  const responsePayload = await buildPresenceUpdatePayload(client.userId, client.userId);
  if (!responsePayload) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
    return;
  }

  client.ws.send(JSON.stringify({
    type: 'presence_updated',
    payload: responsePayload
  }));

  await broadcastPresenceUpdate(client.userId);
  await broadcastSerializedUserUpdate(responsePayload.user);
};

const handleSetStatusProfile = async (
  client: ClientConnection,
  payload: { statusEmoji?: string | null; statusText?: string | null }
) => {
  if (!client.userId) return;

  const nextStatusEmoji = sanitizeStatusEmojiForProfile(payload?.statusEmoji);
  const nextStatusText = sanitizeStatusTextForProfile(payload?.statusText);

  await updateUserProfile({
    id: client.userId,
    status_emoji: nextStatusEmoji,
    status_text: nextStatusText
  });

  const responsePayload = await buildPresenceUpdatePayload(client.userId, client.userId);
  if (!responsePayload) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
    return;
  }

  client.ws.send(JSON.stringify({
    type: 'status_profile_updated',
    payload: responsePayload
  }));

  for (const connection of connectionManager.getClients()) {
    if (!connection.userId || connection.userId === client.userId) {
      continue;
    }

    const viewerPayload = await buildPresenceUpdatePayload(client.userId, connection.userId);
    if (!viewerPayload) {
      continue;
    }

    connection.ws.send(JSON.stringify({
      type: 'status_profile_updated',
      payload: viewerPayload
    }));
  }
};

/** Message types this module answers. */
export const profileHandlers: HandlerMap = {
  set_presence: handleSetPresence,
  set_status_profile: handleSetStatusProfile
};
