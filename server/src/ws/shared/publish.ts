import type { MessageRow } from '../../models';
import { broadcastToChannel } from './channelAccess';
import { toClientMessages } from './messageTargets';

/** Sends a new message to everybody who can see its channel, the way the history shows it. Its files have to be stored before. */
export const publishMessage = async (message: MessageRow): Promise<void> => {
  const [complete] = await toClientMessages([message]);
  if (complete) await broadcastToChannel(message.channel_id, { type: 'new_message', payload: { message: complete } });
};

/** Sends a message again after something about it changed, such as its poll. */
export const publishMessageUpdate = async (message: MessageRow): Promise<void> => {
  const [complete] = await toClientMessages([message]);
  if (complete) await broadcastToChannel(message.channel_id, { type: 'message_updated', payload: { message: complete } });
};
