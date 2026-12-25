import { recordAudit } from '../../audit';
import { getMessagePin, getPinnedMessages, getUserById, MAX_PINNED_MESSAGES, pinMessage, unpinMessage } from '../../models';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { broadcastToChannel, requireChannelPermission, sendError } from '../shared/channelAccess';
import { requireMessage, requireMessageChannel, toClientMessages } from '../shared/messageTargets';

const handleSetMessagePinned = async (client: ClientConnection, payload: { channel_id?: unknown; message_id?: unknown; pinned?: unknown }) => {
  if (!client.userId) return;
  const target = await requireMessage(client, payload);
  if (!target) return;
  const { channel, message } = target;
  if (typeof payload.pinned !== 'boolean') return sendError(client, 'Invalid pin payload');
  if (!(await requireChannelPermission(client, channel.id, 'manage_messages', 'Insufficient permissions to pin messages', 'Message channel not found'))) return;

  if (Boolean(message.pinned_at) !== payload.pinned) {
    if (!payload.pinned) await unpinMessage(message.id);
    else if (!(await pinMessage(channel.id, message.id, client.userId))) {
      return sendError(client, `A channel can have at most ${MAX_PINNED_MESSAGES} pinned messages. Unpin another one first.`);
    }
    const pin = await getMessagePin(message.id);
    if (!pin) return sendError(client, 'Message not found');
    await broadcastToChannel(channel.id, {
      type: 'message_pin_updated',
      payload: { channel_id: channel.id, message_id: message.id, pinned_at: pin.pinned_at ?? null, pinned_by: pin.pinned_by ?? null }
    });
    await recordAudit({
      actorId: client.userId,
      action: payload.pinned ? 'message.pin' : 'message.unpin',
      targetType: 'message',
      targetId: message.id,
      targetName: (await getUserById(message.user_id))?.username ?? null,
      details: { channel_id: channel.id, channel_name: channel.name, author_id: message.user_id }
    });
  }
  client.ws.send(JSON.stringify({
    type: 'message_pin_success', payload: { channel_id: channel.id, message_id: message.id, pinned: payload.pinned }
  }));
};

const handleGetPinnedMessages = async (client: ClientConnection, payload: { channel_id?: unknown }) => {
  if (!client.userId) return;
  const target = await requireMessageChannel(client, payload?.channel_id);
  if (!target) return;
  const { access, channel } = target;
  if (!access.can(client.userId, channel.id, 'read_message_history')) return sendError(client, 'You cannot read older messages in this channel');
  const messages = await toClientMessages(await getPinnedMessages(channel.id), { embeds: false });
  client.ws.send(JSON.stringify({ type: 'pinned_messages', payload: { channel_id: channel.id, messages, limit: MAX_PINNED_MESSAGES } }));
};

export const messagePinHandlers: HandlerMap = {
  set_message_pinned: handleSetMessagePinned,
  get_pinned_messages: handleGetPinnedMessages
};
