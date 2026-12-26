import crypto from 'node:crypto';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { MAX_FORUM_TAGS, MAX_TAG_NAME } from '../../channelRules';
import { isUnicodeEmoji } from '../../emojiText';
import { updateForum, type ForumTag } from '../../models';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { requireChannelPermission } from '../shared/channelAccess';
import { requestIdOf } from '../shared/moderation';
import { reply } from '../shared/reply';
import { syncAccess } from './accessSync';
import { InputError, withInputErrors } from './channelDetails';

/** Tags that exist keep their id, so that they stay on their posts. Others get a new one. */
function readTags(value: unknown, current: readonly ForumTag[]): ForumTag[] {
  if (!Array.isArray(value) || value.length > MAX_FORUM_TAGS) throw new InputError(`A forum can have up to ${MAX_FORUM_TAGS} tags`);
  const known = new Set(current.map(({ id }) => id));
  const names = new Set<string>();
  return value.map((entry): ForumTag => {
    const name = typeof entry?.name === 'string' ? entry.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > MAX_TAG_NAME) throw new InputError(`The name of a tag has to have 1 to ${MAX_TAG_NAME} characters`);
    if (names.has(name.toLowerCase())) throw new InputError(`There are two tags with the name ${name}`);
    names.add(name.toLowerCase());
    const emoji = entry.emoji == null || entry.emoji === '' ? null : entry.emoji;
    if (emoji !== null && (typeof emoji !== 'string' || !isUnicodeEmoji(emoji))) throw new InputError('Invalid emoji');
    // Every id can be used once.
    return { id: known.delete(entry.id) ? entry.id : crypto.randomUUID(), name, emoji };
  });
}

const handleUpdateForum = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const { userId } = client;
  if (!userId) return;
  const id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!(await requireChannelPermission(client, id, 'manage_channels', 'Insufficient permissions to edit this channel'))) return;
  const channel = (await getAccess()).channel(id);
  if (channel?.type !== 'forum') throw new InputError('Only forums have tags');

  const current = channel.tags ?? [];
  const tags = payload.tags === undefined ? undefined : readTags(payload.tags, current);
  const tagRequired = payload.tag_required;
  if (tagRequired !== undefined && typeof tagRequired !== 'boolean') throw new InputError('Invalid forum settings');

  const details: Record<string, unknown> = {};
  if (tags && JSON.stringify(tags) !== JSON.stringify(current)) {
    const show = (list: readonly ForumTag[]) => list.map(({ name, emoji }) => emoji ? `${emoji} ${name}` : name);
    details.tags = { from: show(current), to: show(tags) };
  }
  if (tagRequired !== undefined && tagRequired !== !!channel.tag_required) details.tag_required = { from: !!channel.tag_required, to: tagRequired };
  if (Object.keys(details).length) {
    await updateForum(id, { tags, tagRequired });
    // Everybody has the new tags before the answer.
    await syncAccess();
    await recordAudit({ actorId: userId, action: 'channel.update', targetType: 'channel', targetId: id, targetName: channel.name, details });
  }
  reply(client, 'forum_updated', { request_id: requestIdOf(payload), channel_id: id });
};

/** Message types this module answers. */
export const forumHandlers: HandlerMap = {
  update_forum: (client, payload) => withInputErrors(client, 'Failed to edit the forum', () => handleUpdateForum(client, payload))
};
