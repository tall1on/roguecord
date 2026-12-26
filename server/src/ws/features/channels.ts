import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { CREATABLE_CHANNEL_TYPES, hasMessages } from '../../channelRules';
import { rooms } from '../../mediasoup';
import {
  categoryHasChannels,
  createCategory,
  createChannel,
  deleteCategory,
  deleteChannel,
  getCategories,
  getChannelById,
  getChannels,
  getChannelUnreadStatesForUser,
  getFollowedThreads,
  getNextChannelPosition,
  getServer,
  markChannelReadUpToMessage,
  reorderCategories,
  reorderChannels,
  updateServerSettings
} from '../../models';
import { isFollowing } from '../../threadIndex';
import { logVoiceCallEnded } from '../../voice/callTimer';
import { clearVoiceChannelStats } from '../../voiceAnalytics';
import { ClientConnection, connectionManager } from '../connectionManager';
import { driveParticipants } from '../drive';
import { trackRecordings } from '../driveTrackRecordingsRuntime';
import { abandonDriveRunsForChannel } from '../driveTracks';
import { canInChannel, requireChannelPermission } from '../shared/channelAccess';
import { deleteStoredFiles } from '../shared/files';
import { requireServerPermission } from '../shared/permissionContext';
import { unreadIds } from '../shared/threads';
import { closeRouterSafely } from '../shared/voiceRooms';
import { listedChannels, rememberView, sendVoiceParticipants, syncAccess } from './accessSync';
import { InputError, readFeedUrl, readName, withInputErrors } from './channelDetails';

const handleGetChannels = async (client: ClientConnection, payload?: { threads?: unknown }) => {
  if (!client.userId) return;
  client.threads = payload?.threads === true;

  // Create default category and channel if none exist
  let access = await getAccess();
  if (access.categories.length === 0 && access.channels.length === 0) {
    const category = await createCategory('Text Channels', 0);
    const channel = await createChannel(category.id, 'general', 'text', 0);
    
    // Set welcome channel
    const server = await getServer();
    if (server) {
      await updateServerSettings(server.id, server.title || server.name, server.rulesChannelId || null, channel.id);
    }
  }
  const allUnreadStates = await getChannelUnreadStatesForUser(client.userId);
  const threads = client.threads ? await getFollowedThreads(client.userId, unreadIds(allUnreadStates)) : null;
  access = await getAccess();
  const channels = listedChannels(client, access, client.userId);
  const visible = new Set([...channels, ...threads?.filter(({ id }) => access.can(client.userId, id, 'view_channel')) ?? []].map(({ id }) => id));

  client.ws.send(JSON.stringify({
    type: 'channels_list',
    payload: {
      categories: access.visibleCategories(client.userId),
      channels,
      unreadStates: allUnreadStates.filter(({ channel_id }) => visible.has(channel_id)),
      permissions: rememberView(client, access, client.userId),
      // Tells the app that there are threads here.
      ...(threads ? { threads: threads.filter(({ id }) => visible.has(id)) } : {}),
      uncategorized_category_deleted: !channels.some((channel) => channel.category_id == null)
    }
  }));

  await sendVoiceParticipants(client);
};

const handleMarkChannelRead = async (
  client: ClientConnection,
  payload: { channel_id?: string; last_read_message_id?: string; last_read_message_created_at?: string }
) => {
  if (!client.userId) return;

  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const messageId = typeof payload?.last_read_message_id === 'string' ? payload.last_read_message_id : '';
  const messageCreatedAt = typeof payload?.last_read_message_created_at === 'string' ? payload.last_read_message_created_at : '';

  if (!channelId || !messageId || !messageCreatedAt) {
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel || !hasMessages(channel.type)) {
    return;
  }
  // Nothing is unread in a thread for those who do not follow it.
  if (channel.type === 'thread' && !isFollowing(client.userId, channelId)) return;

  if (!(await canInChannel(client.userId, channelId, 'view_channel'))) return;

  await markChannelReadUpToMessage({
    userId: client.userId,
    channelId,
    messageId,
    messageCreatedAt
  });
};

const addChannel = async (
  client: ClientConnection,
  payload: { category_id?: string | null, name?: string, type?: string, feed_url?: string }
) => {
  const { userId } = client;
  if (!userId) return;
  const name = readName(payload?.name, 'Channel');
  const type = CREATABLE_CHANNEL_TYPES.find((entry) => entry === payload.type);
  if (!type) throw new InputError('Invalid channel type');
  const feedUrl = type === 'rss' ? readFeedUrl(payload.feed_url) : null;
  const categoryId = payload.category_id ?? null;

  const access = await getAccess();
  if (!access.categoryPermissions(userId, categoryId).has('manage_channels')) throw new InputError('Insufficient permissions to create channels');
  if (categoryId !== null && !access.categories.some(({ id }) => id === categoryId)) throw new InputError('Category not found');

  const { id } = await createChannel(categoryId, name, type, await getNextChannelPosition(categoryId), feedUrl);
  await syncAccess();
  await recordAudit({ actorId: userId, action: 'channel.create', targetType: 'channel', targetId: id, targetName: name, details: { type } });
};

const addCategory = async (client: ClientConnection, payload: { name?: string }) => {
  const { userId } = client;
  if (!userId) return;
  const name = readName(payload?.name, 'Category');
  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to create categories'))) return;
  const { id } = await createCategory(name, (await getCategories()).length);
  await syncAccess();
  await recordAudit({ actorId: userId, action: 'category.create', targetType: 'category', targetId: id, targetName: name });
};

const handleReorderChannels = async (
  client: ClientConnection,
  payload: { channels?: Array<{ id?: string; category_id?: string | null; position?: number }> }
) => {
  if (!client.userId) return;

  const requestedUpdates = Array.isArray(payload?.channels) ? payload.channels : [];
  if (!requestedUpdates.length) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel reorder payload is required' } }));
    return;
  }

  const { userId } = client;
  const access = await getAccess();
  const existingById = new Map(access.visibleChannels(userId).map((channel) => [channel.id, channel]));

  const normalizedUpdates: Array<{ id: string; category_id: string | null; position: number }> = [];
  const seenIds = new Set<string>();

  for (const entry of requestedUpdates) {
    const id = typeof entry?.id === 'string' ? entry.id : '';
    if (!id || seenIds.has(id)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid channel reorder payload' } }));
      return;
    }

    const existing = existingById.get(id);
    if (!existing) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel not found for reorder' } }));
      return;
    }

    const position = Number(entry?.position);
    if (!Number.isInteger(position) || position < 0) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid channel reorder position' } }));
      return;
    }

    const categoryId = typeof entry?.category_id === 'string'
      ? entry.category_id
      : entry?.category_id === null
        ? null
        : existing.category_id;

    seenIds.add(id);
    const moved = categoryId !== existing.category_id;
    if (!moved && position === existing.position) continue;
    if (!access.can(userId, id, 'manage_channels') || (moved && !access.categoryPermissions(userId, categoryId).has('manage_channels'))) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Insufficient permissions to reorder channels' } }));
      return;
    }
    if (moved && categoryId !== null && !access.categories.some((category) => category.id === categoryId)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category not found' } }));
      return;
    }
    normalizedUpdates.push({ id, category_id: categoryId, position });
  }

  try {
    await reorderChannels(normalizedUpdates);
    await syncAccess();
    const categoryName = (categoryId: string | null) => access.categories.find((category) => category.id === categoryId)?.name ?? null;
    const moved = normalizedUpdates.filter(({ id, category_id }) => existingById.get(id)!.category_id !== category_id);
    for (const { id, category_id } of moved) {
      const channel = existingById.get(id)!;
      await recordAudit({
        actorId: userId, action: 'channel.update', targetType: 'channel', targetId: id, targetName: channel.name,
        details: { category: { from: categoryName(channel.category_id), to: categoryName(category_id) } }
      });
    }
    if (normalizedUpdates.length && !moved.length) {
      await recordAudit({ actorId: userId, action: 'channel.reorder', details: { channels: normalizedUpdates.map(({ id }) => existingById.get(id)!.name) } });
    }
  } catch (error) {
    console.error('Failed to reorder channels:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to reorder channels' } }));
  }
};

const handleReorderCategories = async (
  client: ClientConnection,
  payload: { categories?: Array<{ id?: string; position?: number }> }
) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to reorder categories'))) {
    return;
  }

  const requestedUpdates = Array.isArray(payload?.categories) ? payload.categories : [];
  if (!requestedUpdates.length) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category reorder payload is required' } }));
    return;
  }

  const existingCategories = await getCategories();
  const existingById = new Map(existingCategories.map((category) => [category.id, category]));
  const normalizedUpdates: Array<{ id: string; position: number }> = [];
  const seenIds = new Set<string>();

  for (const entry of requestedUpdates) {
    const id = typeof entry?.id === 'string' ? entry.id : '';
    if (!id || seenIds.has(id) || !existingById.has(id)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid category reorder payload' } }));
      return;
    }

    const position = Number(entry?.position);
    if (!Number.isInteger(position) || position < 0) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid category reorder position' } }));
      return;
    }

    normalizedUpdates.push({ id, position });
    seenIds.add(id);
  }

  try {
    await reorderCategories(normalizedUpdates);
    await syncAccess();
    await recordAudit({ actorId: client.userId, action: 'category.reorder', details: { categories: normalizedUpdates.map(({ id }) => existingById.get(id)!.name) } });
  } catch (error) {
    console.error('Failed to reorder categories:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to reorder categories' } }));
  }
};

const handleDeleteCategory = async (client: ClientConnection, payload: { category_id?: string }) => {
  if (!client.userId) return;

  const categoryId = typeof payload?.category_id === 'string' ? payload.category_id : '';
  if (!categoryId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category ID is required' } }));
    return;
  }

  const access = await getAccess();
  if (!access.categoryPermissions(client.userId, categoryId).has('manage_channels')) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Insufficient permissions to delete categories' } }));
    return;
  }

  const category = access.categories.find((entry) => entry.id === categoryId);
  if (!category) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category not found' } }));
    return;
  }

  if (await categoryHasChannels(categoryId)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category must be empty before deletion' } }));
    return;
  }

  try {
    await deleteCategory(categoryId);
    await syncAccess();
    await recordAudit({ actorId: client.userId, action: 'category.delete', targetType: 'category', targetId: categoryId, targetName: category.name });
  } catch (error) {
    console.error('Failed to delete category:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete category' } }));
  }
};

const handleDeleteUncategorizedCategory = async (client: ClientConnection) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to delete categories'))) {
    return;
  }

  const channels = await getChannels();
  if (channels.some((channel) => channel.category_id == null)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category must be empty before deletion' } }));
    return;
  }

  connectionManager.broadcastToAuthenticated({
    type: 'uncategorized_category_deleted',
    payload: {}
  });
};

const handleDeleteChannel = async (client: ClientConnection, payload: { channel_id: string }) => {
  if (!client.userId) return;
  const { channel_id } = payload;

  if (!channel_id) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel ID is required' } }));
    return;
  }

  if (!(await requireChannelPermission(client, channel_id, 'manage_channels', 'Insufficient permissions to delete channels'))) {
    return;
  }

  const channel = await getChannelById(channel_id);
  if (!channel) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel not found' } }));
    return;
  }

  try {
    void deleteStoredFiles(await deleteChannel(channel_id));

    if (channel.type === 'voice' || channel.type === 'drive') {
      driveParticipants.removeChannel(channel_id);
      if (channel.type === 'drive') {
        trackRecordings.shutdownChannel(channel_id);
        void abandonDriveRunsForChannel(channel_id).catch(console.error);
      }
      const room = rooms.get(channel_id);
      if (room) {
        for (const peer of room.peers.values()) {
          for (const transport of peer.transports.values()) {
            try {
              if (typeof transport.close === 'function') transport.close();
            } catch (error) {
              console.warn('[WebRTC][server] Failed to close transport during channel deletion', { channel_id, error });
            }
          }
        }
        logVoiceCallEnded(channel_id, room);
        closeRouterSafely(room);
        if (rooms.get(channel_id) === room) rooms.delete(channel_id);
      }
      clearVoiceChannelStats(channel_id);
    }

    await syncAccess();
    await recordAudit({
      actorId: client.userId, action: 'channel.delete', targetType: 'channel', targetId: channel_id, targetName: channel.name, details: { type: channel.type }
    });
  } catch (error) {
    console.error('Failed to delete channel:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete channel' } }));
  }
};

/** Message types this module answers. */
export const channelHandlers: HandlerMap = {
  get_channels: handleGetChannels,
  mark_channel_read: handleMarkChannelRead,
  create_channel: (client, payload) => withInputErrors(client, 'Failed to create channel', () => addChannel(client, payload)),
  create_category: (client, payload) => withInputErrors(client, 'Failed to create category', () => addCategory(client, payload)),
  reorder_channels: handleReorderChannels,
  reorder_categories: handleReorderCategories,
  delete_category: handleDeleteCategory,
  delete_uncategorized_category: handleDeleteUncategorizedCategory,
  delete_channel: handleDeleteChannel
};
