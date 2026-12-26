import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { hasMessages } from '../../channelRules';
import { getNextChannelPosition, renameCategory, updateChannel, type ChannelChanges } from '../../models';
import type { ClientConnection } from '../connectionManager';
import { requireChannelPermission, sendError } from '../shared/channelAccess';
import { MAX_SLOWMODE_SECONDS, slowmodeRemaining } from '../shared/slowmode';
import { syncAccess } from './accessSync';

const MAX_NAME_LENGTH = 100;
const MAX_TOPIC_LENGTH = 1024;
const MAX_FEED_URL_LENGTH = 2048;

/** Something in a request that its sender can correct. The message is for them. */
export class InputError extends Error {}

/** Runs a handler and answers with what was wrong with the request. */
export const withInputErrors = async (client: ClientConnection, failure: string, run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof InputError)) console.error(`${failure}:`, error);
    sendError(client, error instanceof InputError ? error.message : failure);
  }
};

export function readName(value: unknown, what: 'Channel' | 'Category'): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new InputError(`${what} name is required`);
  if (name.length > MAX_NAME_LENGTH) throw new InputError(`${what} names can have up to ${MAX_NAME_LENGTH} characters`);
  return name;
}

export function readFeedUrl(value: unknown): string {
  const url = typeof value === 'string' ? value.trim() : '';
  if (!url) throw new InputError('RSS feed URL is required');
  if (url.length > MAX_FEED_URL_LENGTH || !URL.canParse(url)) throw new InputError('Invalid RSS feed URL');
  if (!/^https?:$/.test(new URL(url).protocol)) throw new InputError('RSS feed URL must use http or https');
  return url;
}

function readTopic(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new InputError('Invalid channel topic');
  const topic = value.replace(/\r\n?/g, '\n').trim();
  if (topic.length > MAX_TOPIC_LENGTH) throw new InputError(`Topics can have up to ${MAX_TOPIC_LENGTH} characters`);
  return topic || null;
}

function readSlowmode(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_SLOWMODE_SECONDS) {
    throw new InputError('Slowmode must be between 0 seconds and 6 hours');
  }
  return value;
}

/** Changes only the fields that are there. */
const updateChannelDetails = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const { userId } = client;
  if (!userId) return;
  const id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!(await requireChannelPermission(client, id, 'manage_channels', 'Insufficient permissions to edit this channel'))) return;
  const access = await getAccess();
  const channel = access.channel(id);
  if (!channel) throw new InputError('Channel not found');

  const changes: ChannelChanges = {};
  if (payload.name !== undefined) changes.name = readName(payload.name, 'Channel');
  if (payload.topic !== undefined) changes.topic = readTopic(payload.topic);
  if (payload.feed_url !== undefined) {
    if (channel.type !== 'rss') throw new InputError('Only RSS channels have a feed');
    changes.feed_url = readFeedUrl(payload.feed_url);
  }
  if (payload.slowmode_seconds !== undefined) {
    // In a forum it is about new posts, and about the messages in each post.
    if (!hasMessages(channel.type) && channel.type !== 'forum') throw new InputError('Only channels with messages have slowmode');
    changes.slowmode_seconds = readSlowmode(payload.slowmode_seconds);
  }
  const categoryName = (categoryId: string | null) => access.categories.find((category) => category.id === categoryId)?.name ?? null;
  if (payload.category_id !== undefined && payload.category_id !== channel.category_id) {
    const categoryId = payload.category_id;
    if (categoryId !== null && typeof categoryId !== 'string') throw new InputError('Category not found');
    const granted = access.categoryPermissions(userId, categoryId);
    if (categoryId !== null && (categoryName(categoryId) === null || !granted.has('view_channel'))) throw new InputError('Category not found');
    if (!granted.has('manage_channels')) throw new InputError('Insufficient permissions to move a channel there');
    changes.category_id = categoryId;
    changes.position = await getNextChannelPosition(categoryId);
  }

  const changed = (['name', 'topic', 'feed_url', 'slowmode_seconds', 'category_id'] as const)
    .filter((key) => changes[key] !== undefined && changes[key] !== channel[key]);
  if (changed.length) {
    if (!(await updateChannel(id, changes))) throw new InputError('Channel not found');
    await syncAccess();
    await recordAudit({
      actorId: userId, action: 'channel.update', targetType: 'channel', targetId: id, targetName: channel.name,
      details: Object.fromEntries(changed.map((key) => key === 'category_id'
        ? ['category', { from: categoryName(channel.category_id), to: categoryName(changes.category_id!) }]
        : [key, { from: channel[key], to: changes[key] }]))
    });
  }
  client.ws.send(JSON.stringify({ type: 'channel_updated', payload: { channel_id: id } }));
};

const updateCategoryDetails = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const { userId } = client;
  if (!userId) return;
  const id = typeof payload?.category_id === 'string' ? payload.category_id : '';
  const access = await getAccess();
  const category = access.categories.find((entry) => entry.id === id);
  const granted = access.categoryPermissions(userId, id);
  // A category without the right to see it shows up when one of its channels can be seen.
  if (!category || !access.visibleCategories(userId).includes(category)) throw new InputError('Category not found');
  if (!granted.has('manage_channels')) throw new InputError('Insufficient permissions to edit this category');

  const name = readName(payload.name, 'Category');
  if (name !== category.name) {
    if (!(await renameCategory(id, name))) throw new InputError('Category not found');
    await syncAccess();
    await recordAudit({
      actorId: userId, action: 'category.update', targetType: 'category', targetId: id, targetName: category.name, details: { name: { from: category.name, to: name } }
    });
  }
  client.ws.send(JSON.stringify({ type: 'category_updated', payload: { category_id: id } }));
};

/** Tells a member how long they still have to wait. Channels they cannot see get no answer, like missing ones. */
const handleGetSlowmode = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const { userId } = client;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!userId || !(await getAccess()).can(userId, channel_id, 'view_channel')) return;
  client.ws.send(JSON.stringify({ type: 'slowmode_state', payload: { channel_id, remaining_ms: await slowmodeRemaining(userId, channel_id) } }));
};

/** Message types this module answers. */
export const channelDetailHandlers: HandlerMap = {
  update_channel: (client, payload) => withInputErrors(client, 'Failed to edit the channel', () => updateChannelDetails(client, payload)),
  update_category: (client, payload) => withInputErrors(client, 'Failed to edit the category', () => updateCategoryDetails(client, payload)),
  get_slowmode: handleGetSlowmode
};
