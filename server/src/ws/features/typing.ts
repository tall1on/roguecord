import { getAccess } from '../../access';
import { hasMessages } from '../../channelRules';
import { getUserById } from '../../models';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { broadcastToChannel, postingProblem } from '../shared/channelAccess';
import { isId } from '../shared/messageTargets';

/** Clients repeat it every few seconds. Anything faster is dropped before it costs anything. */
const SAME_CHANNEL_MS = 2500;
const OTHER_CHANNEL_MS = 500;
const last = new WeakMap<ClientConnection, { channelId: string; at: number }>();

/** Nothing is answered: it is not worth an error message, and nobody waits for it. */
const handleTyping = async (client: ClientConnection, payload: { channel_id?: unknown }) => {
  const channelId = payload?.channel_id;
  if (!client.userId || !isId(channelId)) return;
  const now = Date.now();
  const previous = last.get(client);
  if (previous && now - previous.at < (previous.channelId === channelId ? SAME_CHANNEL_MS : OTHER_CHANNEL_MS)) return;
  last.set(client, { channelId, at: now });

  const channel = (await getAccess()).channel(channelId);
  if (!channel || !hasMessages(channel.type) || await postingProblem(client.userId, channel, false)) return;
  // It would give away that somebody who looks offline is there.
  if ((await getUserById(client.userId))?.presence_status === 'invisible') return;
  await broadcastToChannel(channelId, { type: 'user_typing', payload: { channel_id: channelId, user_id: client.userId } });
};

export const typingHandlers: HandlerMap = { typing: handleTyping };
