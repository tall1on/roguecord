import { WebSocket } from 'ws';
import { currentAccess, getAccess, type AccessSnapshot } from '../../access';
import type { Channel } from '../../models';
import type { ServerPermission } from '../../permissions';
import { signal } from '../../signals';
import { connectionManager, type ClientConnection } from '../connectionManager';
import { replyError as sendError } from './reply';
import { slowmodeProblem, slowmodeRemaining } from './slowmode';

type ChannelMessage = { type: string; payload: any };

/** Everything that is sent to the people in a channel. */
export const channelEvents = signal<{ access: AccessSnapshot; channelId: string; message: ChannelMessage }>();

function deliver(access: AccessSnapshot, channelId: string, message: ChannelMessage, data: string) {
  for (const client of connectionManager.getClients()) {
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
  if (channel.type === 'rss') {
    if (!access.can(userId, channel.id, 'send_rss_messages')) return 'RSS channels are read-only for your role';
  } else if (!access.can(userId, channel.id, 'send_messages')) return 'You cannot write in this channel';
  if (withFiles && !access.can(userId, channel.id, 'attach_files')) return 'You cannot attach files in this channel';
  return null;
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
