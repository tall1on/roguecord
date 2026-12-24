import type { HandlerMap } from '../registry';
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
  getNextChannelPosition,
  getServer,
  getUserById,
  markChannelReadUpToMessage,
  reorderCategories,
  reorderChannels,
  updateServerSettings
} from '../../models';
import { logVoiceCallEnded } from '../../voice/callTimer';
import { clearVoiceChannelStats } from '../../voiceAnalytics';
import { ClientConnection, connectionManager } from '../connectionManager';
import { driveParticipants } from '../drive';
import { trackRecordings } from '../driveTrackRecordingsRuntime';
import { abandonDriveRunsForChannel } from '../driveTracks';
import { deleteStoredFiles } from '../shared/files';
import { getResolvedUser } from '../shared/members';
import { requireServerPermission } from '../shared/permissionContext';
import { closeRouterSafely } from '../shared/voiceRooms';

const handleGetChannels = async (client: ClientConnection) => {
  if (!client.userId) return;

  const categories = await getCategories();
  const channels = await getChannels();
  const unreadStates = await getChannelUnreadStatesForUser(client.userId);

  // Create default category and channel if none exist
  if (categories.length === 0 && channels.length === 0) {
    const category = await createCategory('Text Channels', 0);
    const channel = await createChannel(category.id, 'general', 'text', 0);
    categories.push(category);
    channels.push(channel);
    
    // Set welcome channel
    const server = await getServer();
    if (server) {
      await updateServerSettings(server.id, server.title || server.name, server.rulesChannelId || null, channel.id);
    }
  }

  client.ws.send(JSON.stringify({
    type: 'channels_list',
    payload: {
      categories,
      channels,
      unreadStates,
      uncategorized_category_deleted: !channels.some((channel) => channel.category_id == null)
    }
  }));

  const voiceParticipants: Record<string, any[]> = {};
  const callStartTimes: Record<string, number> = {};
  for (const [channelId, room] of rooms.entries()) {
    if (room.callStartedAt != null) {
      callStartTimes[channelId] = room.callStartedAt;
    }
    const users = [];
    for (const [userId, peer] of room.peers.entries()) {
      const user = await getUserById(userId);
      if (user) {
        const resolvedUser = await getResolvedUser(user.id);
        const resolvedAvatarUrl = resolvedUser?.avatar_url || user.avatar_url;
        const resolvedDriverAvatarUrl = resolvedUser?.driver_avatar_url || user.driver_avatar_url;

        users.push({
          id: user.id,
          username: user.username,
          avatar_url: resolvedAvatarUrl,
          driver_avatar_url: resolvedDriverAvatarUrl,
          isMuted: peer.isMuted,
          isDeafened: peer.isDeafened
        });
      }
    }
    voiceParticipants[channelId] = users;
  }

  client.ws.send(JSON.stringify({
    type: 'voice_participants_list',
    payload: { participants: voiceParticipants, callStartTimes }
  }));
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
  if (!channel || (channel.type !== 'text' && channel.type !== 'rss')) {
    return;
  }

  await markChannelReadUpToMessage({
    userId: client.userId,
    channelId,
    messageId,
    messageCreatedAt
  });
};

const handleCreateChannel = async (
  client: ClientConnection,
  payload: { category_id: string | null, name: string, type: 'text' | 'voice' | 'rss' | 'folder' | 'drive', feed_url?: string }
) => {
  if (!client.userId) return;
  const { category_id, name, type } = payload;

  const normalizedName = (name || '').trim();
  if (!normalizedName) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel name is required' } }));
    return;
  }

  if (type !== 'text' && type !== 'voice' && type !== 'rss' && type !== 'folder' && type !== 'drive') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid channel type' } }));
    return;
  }

  const normalizedFeedUrl = typeof payload.feed_url === 'string' ? payload.feed_url.trim() : '';
  if (type === 'rss') {
    if (!normalizedFeedUrl) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'RSS feed URL is required' } }));
      return;
    }

    try {
      const feedUrl = new URL(normalizedFeedUrl);
      if (feedUrl.protocol !== 'http:' && feedUrl.protocol !== 'https:') {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'RSS feed URL must use http or https' } }));
        return;
      }
    } catch {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid RSS feed URL' } }));
      return;
    }
  }

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to create channels'))) {
    return;
  }

  try {
    const nextPosition = await getNextChannelPosition(category_id);
    const channel = await createChannel(category_id, normalizedName, type, nextPosition, type === 'rss' ? normalizedFeedUrl : null);

    // Broadcast to all authenticated users
    connectionManager.broadcastToAuthenticated({
      type: 'channel_created',
      payload: { channel }
    });
  } catch (error) {
    console.error('Failed to create channel:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to create channel' } }));
  }
};

const handleCreateCategory = async (
  client: ClientConnection,
  payload: { name?: string }
) => {
  if (!client.userId) return;

  const normalizedName = typeof payload?.name === 'string' ? payload.name.trim() : '';
  if (!normalizedName) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category name is required' } }));
    return;
  }

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to create categories'))) {
    return;
  }

  try {
    const categories = await getCategories();
    const category = await createCategory(normalizedName, categories.length);

    connectionManager.broadcastToAuthenticated({
      type: 'category_created',
      payload: { category }
    });
  } catch (error) {
    console.error('Failed to create category:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to create category' } }));
  }
};

const handleReorderChannels = async (
  client: ClientConnection,
  payload: { channels?: Array<{ id?: string; category_id?: string | null; position?: number }> }
) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to reorder channels'))) {
    return;
  }

  const requestedUpdates = Array.isArray(payload?.channels) ? payload.channels : [];
  if (!requestedUpdates.length) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel reorder payload is required' } }));
    return;
  }

  const existingChannels = await getChannels();
  const existingById = new Map(existingChannels.map((channel) => [channel.id, channel]));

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

    normalizedUpdates.push({ id, category_id: categoryId, position });
    seenIds.add(id);
  }

  try {
    await reorderChannels(normalizedUpdates);
    const channels = await getChannels();

    connectionManager.broadcastToAuthenticated({
      type: 'channels_reordered',
      payload: { channels }
    });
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
    const categories = await getCategories();

    connectionManager.broadcastToAuthenticated({
      type: 'categories_reordered',
      payload: { categories }
    });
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

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to delete categories'))) {
    return;
  }

  const categories = await getCategories();
  if (!categories.some((category) => category.id === categoryId)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category not found' } }));
    return;
  }

  if (await categoryHasChannels(categoryId)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category must be empty before deletion' } }));
    return;
  }

  try {
    await deleteCategory(categoryId);
    const nextCategories = await getCategories();

    connectionManager.broadcastToAuthenticated({
      type: 'category_deleted',
      payload: { category_id: categoryId, categories: nextCategories }
    });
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

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to delete channels'))) {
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

    connectionManager.broadcastToAuthenticated({
      type: 'channel_deleted',
      payload: { channel_id }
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
  create_channel: handleCreateChannel,
  create_category: handleCreateCategory,
  reorder_channels: handleReorderChannels,
  reorder_categories: handleReorderCategories,
  delete_category: handleDeleteCategory,
  delete_uncategorized_category: handleDeleteUncategorizedCategory,
  delete_channel: handleDeleteChannel
};
