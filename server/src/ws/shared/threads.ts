import { WebSocket } from 'ws';
import { getAccess, type AccessSnapshot } from '../../access';
import {
  addMessageExtra, dbAll, getChannelUnreadStatesForUser, getFollowedThreads, getThreads, getThreadsOfMessages,
  type ChannelUnreadState, type MessageRow, type Thread
} from '../../models';
import { threadFollowed } from '../../signals';
import { findThread } from '../../threadIndex';
import { connectionManager, type ClientConnection } from '../connectionManager';
import { broadcastToChannel, channelEvents } from './channelAccess';
import { toClientMessages } from './messageTargets';

const ANNOUNCE_DELAY_MS = 250;

// A message shows the thread that was started from it.
addMessageExtra('thread', getThreadsOfMessages);

export const unreadIds = (states: readonly ChannelUnreadState[]) => new Set(states.filter(({ unread }) => unread).map(({ channel_id }) => channel_id));

/** Tells everybody who can see their channels how threads look now. */
export async function announceThreads(ids: readonly string[]): Promise<void> {
  for (const thread of await getThreads(ids)) await broadcastToChannel(thread.parent_id, { type: 'thread_updated', payload: { thread } });
}

const waiting = new Set<string>();
/** Several messages in a row are announced together. */
function announceSoon(threadId: string) {
  if (!waiting.size) {
    setTimeout(() => {
      const ids = [...waiting];
      waiting.clear();
      announceThreads(ids).catch((error) => console.error('Could not announce changed threads:', error));
    }, ANNOUNCE_DELAY_MS).unref();
  }
  waiting.add(threadId);
}
channelEvents.on(({ channelId, message: { type } }) => {
  if ((type === 'new_message' || type === 'message_deleted' || type === 'messages_deleted') && findThread(channelId)) announceSoon(channelId);
});

threadFollowed.on(({ thread, userIds, following }) => {
  const data = JSON.stringify({ type: 'thread_followed', payload: { thread, following } });
  for (const { userId, threads, ws } of connectionManager.getClients()) {
    if (threads && userId && userIds.includes(userId) && ws.readyState === WebSocket.OPEN) ws.send(data);
  }
});

/** For channels that somebody can see again: the threads in them that they follow. */
export async function sendFollowedThreads(client: ClientConnection, channelIds: readonly string[]): Promise<void> {
  const { userId } = client;
  if (!userId) return;
  const states = await getChannelUnreadStatesForUser(userId);
  const threads = await getFollowedThreads(userId, unreadIds(states), channelIds);
  const access = await getAccess();
  const visible = new Set(threads.filter(({ id }) => access.can(userId, id, 'view_channel')).map(({ id }) => id));
  if (!visible.size || client.userId !== userId || client.ws.readyState !== WebSocket.OPEN) return;
  client.ws.send(JSON.stringify({
    type: 'followed_threads',
    payload: { threads: threads.filter(({ id }) => visible.has(id)), unreadStates: states.filter(({ channel_id }) => visible.has(channel_id)) }
  }));
}

/** The messages that threads began with, for those who may read them. */
export async function loadStarters(access: AccessSnapshot, userId: string, threads: readonly Thread[]) {
  const ids = threads.filter(({ id }) => access.can(userId, id, 'read_message_history')).flatMap(({ starter_message_id }) => starter_message_id ?? []);
  if (!ids.length) return [];
  return toClientMessages(await dbAll<MessageRow>('SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]), { embeds: false });
}
