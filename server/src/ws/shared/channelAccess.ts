import { WebSocket } from 'ws';
import { currentAccess, getAccess, type AccessSnapshot } from '../../access';
import { hasMessages, hasThreads } from '../../channelRules';
import type { Channel } from '../../models';
import type { ServerPermission } from '../../permissions';
import { signal } from '../../signals';
import { findThread } from '../../threadIndex';
import { connectionManager, type ClientConnection } from '../connectionManager';
import { replyError as sendError } from './reply';
import { slowmodeProblem, slowmodeRemaining } from './slowmode';

type ChannelMessage = { type: string; payload: any };

/** Everything that is sent to the people in a channel. */
export const channelEvents = signal<{ access: AccessSnapshot; channelId: string; message: ChannelMessage }>();

function deliver(access: AccessSnapshot, channelId: string, message: ChannelMessage, data: string) {
  // Older apps would take a thread for a channel that they do not know.
  const isThread = !!findThread(channelId) || message.type.startsWith('thread_');
  for (const client of connectionManager.getClients()) {
    if (isThread && !client.threads) continue;
    if (client.ws.readyState === WebSocket.OPEN && access.can(client.userId, channelId, 'view_channel')) client.ws.send(data);
  }
  channelEvents.emit({ access, channelId, message });
}

let queue: Promise<void> | null = null;

/**
 * Sends a message to everybody who can see the channel. Usually that happens right away. After a permission change
 * the new rules are loaded first; await the result to send something after it.
 */
export function broadcastToChannel(channelId: string, message: ChannelMessage): Promise<void> | void {
  const data = JSON.stringify(message);
  const access = currentAccess();
  if (access && !queue) return deliver(access, channelId, message, data);
  const turn = (queue ?? Promise.resolve())
    .then(async () => deliver(await getAccess(), channelId, message, data))
    .catch((error) => console.error('Could not deliver a channel message:', error))
    .finally(() => { if (queue === turn) queue = null; });
  queue = turn;
  return turn;
}

export { sendError };

export const canInChannel = async (userId: string | undefined, channelId: string, permission: ServerPermission): Promise<boolean> =>
  (await getAccess()).can(userId, channelId, permission);

/**
 * Checks a permission in a channel and answers the client if it is missing. A channel the member cannot see
 * looks like one that does not exist.
 */
export async function requireChannelPermission(
  client: ClientConnection,
  channelId: string,
  permission: ServerPermission,
  errorMessage: string,
  notFoundMessage = 'Channel not found'
): Promise<boolean> {
  const access = await getAccess();
  if (!access.can(client.userId, channelId, 'view_channel')) sendError(client, notFoundMessage);
  else if (!access.can(client.userId, channelId, permission)) sendError(client, errorMessage);
  else return true;
  return false;
}

/** Why a member may not write in a channel, or null if they may. Changing an own message needs the same rights as sending it. */
export async function writingProblem(userId: string, channel: Pick<Channel, 'id' | 'type'>, withFiles: boolean): Promise<string | null> {
  const access = await getAccess();
  if (!access.can(userId, channel.id, 'view_channel')) return 'Channel not found';
  if (!hasMessages(channel.type)) return 'Message channel not found';
  if (channel.type === 'rss') {
    if (!access.can(userId, channel.id, 'send_rss_messages')) return 'RSS channels are read-only for your role';
  } else if (!access.can(userId, channel.id, 'send_messages')) {
    if (channel.type !== 'thread') return 'You cannot write in this channel';
    return findThread(channel.id)?.locked ? 'This thread is locked' : 'You cannot write in the threads of this channel';
  }
  if (withFiles && !access.can(userId, channel.id, 'attach_files')) return 'You cannot attach files in this channel';
  return null;
}

/** Why a member cannot start a thread in a channel now, or null if they can. With a message in it, slowmode counts too. */
export async function newThreadProblem(userId: string, channel: Pick<Channel, 'id' | 'type'>, withFiles: boolean, withMessage = true): Promise<string | null> {
  const access = await getAccess();
  if (!access.can(userId, channel.id, 'view_channel')) return 'Channel not found';
  if (!hasThreads(channel.type)) return 'There are no threads in this channel';
  if (!access.can(userId, channel.id, 'create_threads')) return channel.type === 'forum' ? 'You cannot create posts in this forum' : 'You cannot create threads in this channel';
  if (withMessage && !access.can(userId, channel.id, 'send_messages_in_threads')) return 'You cannot write in the threads of this channel';
  if (withFiles && !access.can(userId, channel.id, 'attach_files')) return 'You cannot attach files in this channel';
  const wait = withMessage ? await slowmodeRemaining(userId, channel.id) : 0;
  return wait ? slowmodeProblem(wait) : null;
}

/**
 * Why a member cannot post in a channel now, or null if they can. Every way to post has to ask, and then call
 * `claimSlowmode` right before the message is created.
 */
export async function postingProblem(userId: string, channel: Pick<Channel, 'id' | 'type'>, withFiles: boolean): Promise<string | null> {
  const problem = await writingProblem(userId, channel, withFiles);
  if (problem) return problem;
  const wait = await slowmodeRemaining(userId, channel.id);
  return wait ? slowmodeProblem(wait) : null;
}
