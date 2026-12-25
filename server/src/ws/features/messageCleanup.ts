import { recordAudit } from '../../audit';
import { deleteMessagesByIds, findMessages, getUserById } from '../../models';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { broadcastToChannel, requireChannelPermission, sendError } from '../shared/channelAccess';
import { deleteStoredFiles } from '../shared/files';
import { isId, moderatableAuthors, requireMessageChannel } from '../shared/messageTargets';

const MAX_SELECTED = 200;
const MAX_LATEST = 1000;
/** For everything of one member. Keeps the transaction and the event at a size that nobody notices. */
const MAX_AT_ONCE = 10_000;
const MAX_HOURS = 24 * 365 * 10;

type CleanupPayload = { channel_id?: unknown; message_ids?: unknown; user_id?: unknown; count?: unknown; within_hours?: unknown };

const isCount = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max;

/**
 * Deletes several messages: those in `message_ids`, or the newest `count`, or everything of `user_id`, the last two
 * optionally only `within_hours`. Messages of members the client cannot moderate stay and are counted as skipped.
 */
const handleBulkDelete = async (client: ClientConnection, payload: CleanupPayload) => {
  if (!client.userId) return;
  const target = await requireMessageChannel(client, payload?.channel_id);
  if (!target) return;
  const { access, channel } = target;
  if (!(await requireChannelPermission(client, channel.id, 'manage_messages', 'Insufficient permissions to delete messages', 'Message channel not found'))) return;

  const { message_ids: ids, user_id: authorId, count, within_hours: hours } = payload;
  const bySelection = Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_SELECTED && ids.every(isId)
    && authorId == null && count == null && hours == null;
  const byRule = ids == null && (authorId != null || count != null) && (authorId == null || isId(authorId))
    && (count == null || isCount(count, MAX_LATEST)) && (hours == null || isCount(hours, MAX_HOURS));
  if (!bySelection && !byRule) return sendError(client, 'Invalid delete payload');

  const limit = (count as number | undefined) ?? MAX_AT_ONCE;
  const found = await findMessages(channel.id, bySelection
    ? { ids: ids as string[] }
    : { authorId: authorId as string | undefined, withinHours: hours as number | undefined, limit: limit + 1 });
  const matching = found.slice(0, limit);
  const authors = await moderatableAuthors(access, client.userId, matching.map((message) => message.user_id));
  const deleted = matching.filter((message) => authors.has(message.user_id));
  const skipped = matching.length - deleted.length;
  if (skipped && !deleted.length) return sendError(client, 'You can only delete messages from members below your highest role');

  if (deleted.length) {
    const messageIds = deleted.map(({ id }) => id);
    const files = await deleteMessagesByIds(messageIds);
    await broadcastToChannel(channel.id, { type: 'messages_deleted', payload: { channel_id: channel.id, message_ids: messageIds } });
    await recordAudit({
      actorId: client.userId,
      action: 'message.bulk_delete',
      targetType: 'channel',
      targetId: channel.id,
      targetName: channel.name,
      details: {
        count: deleted.length, files: files.length, method: bySelection ? 'selection' : authorId ? 'member' : 'latest',
        ...(authorId ? { author_id: authorId, author_name: (await getUserById(authorId as string))?.username ?? null } : {}),
        ...(hours ? { within_hours: hours } : {})
      }
    });
    // Nothing refers to them anymore, and there can be many in a slow storage.
    void deleteStoredFiles(files);
  }
  client.ws.send(JSON.stringify({
    type: 'bulk_delete_success',
    payload: { channel_id: channel.id, deleted: deleted.length, skipped, more: count == null && found.length > matching.length }
  }));
};

export const messageCleanupHandlers: HandlerMap = { bulk_delete_messages: handleBulkDelete };
