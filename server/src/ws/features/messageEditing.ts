import { filterMessage } from '../../messages/filters';
import { updateMentions } from '../../messages/mentions';
import { embedText } from '../../messages/richEmbeds';
import { getMessageAttachments, getMessageById, getPoll, getStoredEmbeds, isStickerMessage, saveMessageEmbeds, updateMessageContent } from '../../models';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { readBotEmbeds, withEmbedText } from '../shared/botEmbeds';
import { broadcastToChannel, sendError, writingProblem } from '../shared/channelAccess';
import { messageTextProblem, requireMessage, toClientMessages } from '../shared/messageTargets';

const handleEditMessage = async (client: ClientConnection, payload: { channel_id?: unknown; message_id?: unknown; content?: unknown; embeds?: unknown }) => {
  if (!client.userId) return;
  const target = await requireMessage(client, payload);
  if (!target) return;
  const { channel, message } = target;
  if (message.user_id !== client.userId) return sendError(client, 'You can only edit your own messages');
  if (await isStickerMessage(message.id)) return sendError(client, 'Stickers cannot be edited');
  if (await getPoll(message.id)) return sendError(client, 'A poll cannot be changed any more');

  const files = (await getMessageAttachments([message.id]))[message.id] ?? [];
  const cards = readBotEmbeds(client, payload.embeds);
  if (cards === false) return;
  const allCards = cards ?? (await getStoredEmbeds([message.id])).get(message.id);
  const problem = await writingProblem(client.userId, channel, false) ?? messageTextProblem(payload.content, files.length > 0 || Boolean(allCards?.length));
  if (problem) return sendError(client, problem);

  const content = (payload.content as string).trim();
  const refusal = await filterMessage({ userId: client.userId, channelId: channel.id, content: withEmbedText(content, allCards), fileNames: files.map((file) => file.original_name), isEdit: true });
  if (refusal) return sendError(client, refusal);
  if (cards) await saveMessageEmbeds(message.id, cards, embedText(cards));
  if (await updateMessageContent(message.id, content) || cards) {
    const row = await getMessageById(message.id);
    if (row) await updateMentions(row);
    // Loading link previews takes time. If the text changed again or is gone, whoever did that tells the clients.
    const [updated] = row ? await toClientMessages([row]) : [];
    if (updated && (await getMessageById(message.id))?.content === updated.content) {
      await broadcastToChannel(channel.id, { type: 'message_updated', payload: { message: updated } });
    }
  }
  client.ws.send(JSON.stringify({ type: 'message_edit_success', payload: { channel_id: channel.id, message_id: message.id } }));
};

export const messageEditingHandlers: HandlerMap = { edit_message: handleEditMessage };
