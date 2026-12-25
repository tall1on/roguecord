import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import {
  changeNotificationSetting,
  getChannelUnreadStatesForUser,
  getNotificationSettings,
  markChannelReadUpToMessage,
  NOTIFICATION_LEVELS,
  type NotificationSetting
} from '../../models';
import { connectionManager, type ClientConnection } from '../connectionManager';
import { replyError } from '../shared/reply';

const MAX_MUTE_S = 366 * 24 * 60 * 60;

/** `now` is there because the clocks of server and app can differ. */
async function describeSettings(userId: string) {
  const access = await getAccess();
  const settings = (await getNotificationSettings(userId)).filter(({ channel_id }) => !channel_id || access.can(userId, channel_id, 'view_channel'));
  return { type: 'notification_settings', payload: { now: Date.now(), settings } };
}

const handleGetSettings = async (client: ClientConnection) => {
  if (client.userId) client.ws.send(JSON.stringify(await describeSettings(client.userId)));
};

/** Changes the given fields for a channel, or for the whole server without `channel_id`. All devices of the member hear about it. */
const handleSetSettings = async (client: ClientConnection, payload: Record<string, unknown>) => {
  if (!client.userId) return;
  const { userId } = client;
  const channel_id = payload?.channel_id ?? null;
  if (channel_id !== null) {
    if (typeof channel_id !== 'string' || !(await getAccess()).can(userId, channel_id, 'view_channel')) return replyError(client, 'Channel not found');
  }

  const changes: Partial<NotificationSetting> = {};
  const { level, suppress_everyone, mute_for } = payload ?? {};
  if (level !== undefined) {
    const known = NOTIFICATION_LEVELS.find((entry) => entry === level);
    if (level !== null && !known) return replyError(client, 'Invalid notification settings');
    changes.level = known ?? null;
  }
  if (suppress_everyone !== undefined) {
    if (suppress_everyone !== null && typeof suppress_everyone !== 'boolean') return replyError(client, 'Invalid notification settings');
    changes.suppress_everyone = suppress_everyone;
  }
  // Seconds, 0 for good, or null to end it.
  if (mute_for !== undefined) {
    if (mute_for === null || mute_for === 0) changes.muted_until = mute_for;
    else if (typeof mute_for === 'number' && mute_for > 0 && mute_for <= MAX_MUTE_S) changes.muted_until = Date.now() + Math.round(mute_for * 1000);
    else return replyError(client, 'Invalid notification settings');
  }

  await changeNotificationSetting(userId, channel_id, changes);
  connectionManager.sendToUser(userId, await describeSettings(userId));
};

/** One channel, or all of them. */
const handleMarkRead = async (client: ClientConnection, payload: { channel_id?: unknown }) => {
  if (!client.userId) return;
  const { userId } = client;
  const access = await getAccess();
  const channelIds: string[] = [];
  for (const state of await getChannelUnreadStatesForUser(userId)) {
    const { channel_id: channelId, latest_message_id: messageId, latest_message_created_at: messageCreatedAt } = state;
    if ((payload?.channel_id && payload.channel_id !== channelId) || !access.can(userId, channelId, 'view_channel')) continue;
    if (state.unread && messageId && messageCreatedAt) await markChannelReadUpToMessage({ userId, channelId, messageId, messageCreatedAt });
    channelIds.push(channelId);
  }
  connectionManager.sendToUser(userId, { type: 'channels_marked_read', payload: { channel_ids: channelIds } });
};

/** Message types this module answers. */
export const notificationHandlers: HandlerMap = {
  get_notification_settings: handleGetSettings,
  set_notification_settings: handleSetSettings,
  mark_channels_read: handleMarkRead
};
