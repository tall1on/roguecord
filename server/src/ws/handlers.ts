import { rooms } from '../mediasoup';
import { connectionManager, type ClientConnection } from './connectionManager';
import { driveParticipants } from './drive';
import { auditLogHandlers } from './features/auditLog';
import { authHandlers } from './features/auth';
import { automodHandlers } from './features/automod';
import { botHandlers } from './features/bots';
import { channelDetailHandlers } from './features/channelDetails';
import { channelHandlers } from './features/channels';
import { commandHandlers } from './features/commands';
import { communityHandlers } from './features/community';
import { communitySettingsHandlers } from './features/communitySettings';
import { communitySyncHandlers } from './features/communitySync';
import { complaintHandlers } from './features/complaints';
import { driveHandlers } from './features/drive';
import { driveRecordingHandlers } from './features/driveRecordings';
import { expressionHandlers } from './features/expressions';
import { eventHandlers } from './features/events';
import { folderHandlers } from './features/folders';
import { assistantHandlers } from './features/assistants';
import { inboxSettingsHandlers } from './features/inboxSettings';
import { inviteHandlers } from './features/invites';
import { mentionHandlers } from './features/mentions';
import { messageCleanupHandlers } from './features/messageCleanup';
import { messageEditingHandlers } from './features/messageEditing';
import { messagePinHandlers } from './features/messagePins';
import { messageHandlers } from './features/messages';
import { messageSearchHandlers } from './features/messageSearch';
import { moderationHandlers } from './features/moderation';
import { moderationSyncHandlers } from './features/moderationSync';
import { nicknameHandlers } from './features/nicknames';
import { notificationHandlers } from './features/notifications';
import { overrideHandlers } from './features/overrides';
import { permissionInsightHandlers } from './features/permissionInsight';
import { pollHandlers } from './features/polls';
import { privilegeKeyHandlers } from './features/privilegeKeys';
import { profileHandlers } from './features/profile';
import { roleHandlers } from './features/roles';
import { serverTagHandlers } from './features/serverTags';
import { serverSettingsHandlers } from './features/serverSettings';
import { soundboardHandlers } from './features/soundboard';
import { forumHandlers } from './features/forums';
import { threadHandlers } from './features/threads';
import { timeoutHandlers } from './features/timeouts';
import { typingHandlers } from './features/typing';
import { uploadHandlers } from './features/uploads';
import { handleLeaveVoiceChannel, voiceHandlers } from './features/voice';
import { voiceActivityHandlers } from './features/voiceActivity';
import { voiceChannelHandlers } from './features/voiceChannels';
import { voiceConsumerHandlers } from './features/voiceConsumers';
import { voiceModerationHandlers } from './features/voiceModeration';
import { voiceProducerHandlers } from './features/voiceProducers';
import { voiceWhisperHandlers } from './features/voiceWhisper';
import { webhookHandlers } from './features/webhooks';
import { disconnectInbox, handleInbox } from './inbox';
import { createRegistry } from './registry';
import { mayBotUse } from './shared/bots';
import { mayUseMedia } from './shared/mediaGuard';
import { broadcastPresenceUpdate } from './shared/members';
import { clientOwnsAnyRoom } from './shared/voiceRooms';

const registry = createRegistry(
  { ping: client => client.ws.send(JSON.stringify({ type: 'pong', payload: {} })) },
  assistantHandlers,
  auditLogHandlers,
  authHandlers,
  automodHandlers,
  botHandlers,
  channelHandlers,
  commandHandlers,
  communityHandlers,
  communitySettingsHandlers,
  communitySyncHandlers,
  complaintHandlers,
  channelDetailHandlers,
  driveHandlers,
  driveRecordingHandlers,
  expressionHandlers,
  eventHandlers,
  folderHandlers,
  messageCleanupHandlers,
  messageEditingHandlers,
  mentionHandlers,
  inboxSettingsHandlers,
  inviteHandlers,
  messageHandlers,
  messagePinHandlers,
  messageSearchHandlers,
  moderationHandlers,
  notificationHandlers,
  pollHandlers,
  privilegeKeyHandlers,
  moderationSyncHandlers,
  nicknameHandlers,
  overrideHandlers,
  permissionInsightHandlers,
  profileHandlers,
  roleHandlers,
  serverSettingsHandlers,
  serverTagHandlers,
  soundboardHandlers,
  threadHandlers,
  forumHandlers,
  timeoutHandlers,
  typingHandlers,
  uploadHandlers,
  voiceHandlers,
  voiceActivityHandlers,
  voiceChannelHandlers,
  voiceConsumerHandlers,
  voiceModerationHandlers,
  voiceProducerHandlers,
  voiceWhisperHandlers,
  webhookHandlers
);

export const handleMessage = async (client: ClientConnection, messageStr: string) => {
  let requestId: string | undefined;
  let messageType: string | undefined;
  try {
    const message = JSON.parse(messageStr);
    const { type, payload } = message;
    if (client.isBot && !mayBotUse(type)) return client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Bots cannot do that' } }));
    if (typeof type === 'string' && type.startsWith('dm:')) return await handleInbox(client, type, payload);
    messageType = type;
    requestId = typeof payload?.request_id === 'string' ? payload.request_id : undefined;
    if (type === 'auth:request' || type === 'auth:response') {
      const ownsDriveChannels = driveParticipants.channelsFor(client).length > 0;
      if (ownsDriveChannels || clientOwnsAnyRoom(client)) {
        client.ws.send(JSON.stringify({
          type: 'error',
          payload: { message: `Leave ${ownsDriveChannels ? 'drive' : 'voice'} channels before changing identity` }
        }));
        return;
      }
    }
    if (!await mayUseMedia(client, type, payload)) return;

    const handler = registry.get(type);
    if (handler) await handler(client, payload, type);
    else console.warn(`Unknown message type: ${type}`);
  } catch (error) {
    // JSON parse errors can include the original input, including private coordinates.
    const detail = messageType && !messageType.startsWith('drive_') ? [error] : [];
    console.error('Error handling message type:', messageType || 'invalid JSON', ...detail);
    client.ws.send(JSON.stringify({ type: 'error', payload: {
      message: messageType === 'drive_location_update' && error instanceof Error ? error.message : 'Internal server error',
      ...(requestId ? { request_id: requestId } : {})
    } }));
  }
};

export const handleClientDisconnect = (client: ClientConnection) => {
  disconnectInbox(client);
  if (!client.userId) return;

  for (const channel_id of driveParticipants.channelsFor(client)) {
    handleLeaveVoiceChannel(client, { channel_id }, { keepTrackRuns: true }).catch(console.error);
    driveParticipants.leave(channel_id, client);
  }
  // A dropped connection keeps in-progress recordings alive; only an explicit leave stops them
  // so the driver can keep recording through a short outage and upload once reconnected.

  for (const [channel_id, room] of rooms.entries()) {
    if (room.type === 'drive') continue;
    const peer = room.peers.get(client.userId);
    if (peer && (!peer.ownerClient || peer.ownerClient === client)) {
      handleLeaveVoiceChannel(client, { channel_id }).catch(console.error);
    }
  }

  // Broadcast to others that this user is offline, only if they have no other active connections
  if (!connectionManager.isUserOnline(client.userId, client)) {
    broadcastPresenceUpdate(client.userId).catch((error) => console.error('Could not announce a disconnect:', error));
  }
};
