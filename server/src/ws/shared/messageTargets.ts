import { getAccess, type AccessSnapshot } from '../../access';
import { hasMessages } from '../../channelRules';
import { getLengthProblem } from '../../messageText';
import { dbAll, getMessageById, hydrateMessages, type Channel, type Message, type MessageRow } from '../../models';
import { getHighestRolePosition } from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import { sendError } from './channelAccess';
import { enrichMessageAttachmentsForClient } from './files';

/** Why this cannot be the text of a message, or null if it can. A message with files needs no text. */
export const messageTextProblem = (content: unknown, hasFiles: boolean): string | null => {
  if (typeof content !== 'string') return 'Invalid message';
  return getLengthProblem(content) ?? (content.trim() || hasFiles ? null : 'A message needs some text');
};

export const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128;

/** Why a new message in this channel cannot answer that one, or null if it can or answers none. */
export async function replyProblem(userId: string, channelId: string, messageId: unknown): Promise<string | null> {
  if (messageId === null) return null;
  const message = isId(messageId) ? await getMessageById(messageId) : undefined;
  return message?.channel_id === channelId && (await getAccess()).can(userId, channelId, 'read_message_history') ? null : 'Reply target not found';
}

/** The channel, if it has messages and the client can see it. Otherwise the client is told that there is none. */
export async function requireMessageChannel(client: ClientConnection, channelId: unknown): Promise<{ access: AccessSnapshot; channel: Channel } | null> {
  const access = await getAccess();
  const channel = isId(channelId) ? access.channel(channelId) : undefined;
  if (channel && hasMessages(channel.type) && access.can(client.userId, channel.id, 'view_channel')) return { access, channel };
  sendError(client, 'Message channel not found');
  return null;
}

/** The message a payload names with `channel_id` and `message_id`, if the client can see its channel. */
export async function requireMessage(
  client: ClientConnection, payload: { channel_id?: unknown; message_id?: unknown } | undefined
): Promise<{ access: AccessSnapshot; channel: Channel; message: Message } | null> {
  const found = await requireMessageChannel(client, payload?.channel_id);
  if (!found) return null;
  const message = isId(payload?.message_id) ? await getMessageById(payload.message_id) : undefined;
  if (message?.channel_id === found.channel.id) return { ...found, message };
  sendError(client, 'Message not found');
  return null;
}

/**
 * Whose messages somebody with `manage_messages` may delete: their own, those of members below their highest role, and
 * those of accounts that no longer exist.
 */
export async function moderatableAuthors(access: AccessSnapshot, userId: string, authorIds: Iterable<string>): Promise<Set<string>> {
  const ids = [...new Set(authorIds)];
  const existing = new Set((await dbAll<{ id: string }>('SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]))
    .map(({ id }) => id));
  const own = getHighestRolePosition(access.rolesOf(userId));
  return new Set(ids.filter((id) => id === userId || !existing.has(id) || getHighestRolePosition(access.rolesOf(id)) < own));
}

/** Messages the way clients get them, with everything that belongs to them. */
export const toClientMessages = async (rows: MessageRow[], options?: { embeds?: boolean }) =>
  enrichMessageAttachmentsForClient(await hydrateMessages(rows, options));
