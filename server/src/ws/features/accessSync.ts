import { WebSocket } from 'ws';
import { getAccess, onAccessChanged, type AccessSnapshot } from '../../access';
import { hasThreads } from '../../channelRules';
import { getUserById } from '../../models';
import { rooms } from '../../mediasoup';
import { connectionManager, type ClientConnection } from '../connectionManager';
import { getResolvedUser } from '../shared/members';
import { describePermissions, sendRolePreview } from '../shared/permissionView';
import { sendFollowedThreads } from '../shared/threads';
import { voiceState } from '../shared/voiceState';
import { refreshWatchers } from '../watch';
import { syncAllCommunity } from './communitySync';
import { syncAllModeration } from './moderationSync';
import { enforceVoiceAccess } from './voice';

/** The channels in the list of a client. Older apps cannot show forums. */
export const listedChannels = (client: ClientConnection, access: AccessSnapshot, userId: string) =>
  access.visibleChannels(userId).filter(({ type }) => client.threads || type !== 'forum');

/** Remembers what the client was told, so that later changes can be sent as differences. */
export function rememberView(client: ClientConnection, access: AccessSnapshot, userId: string) {
  const permissions = describePermissions(access, userId);
  client.view = {
    channels: new Map(listedChannels(client, access, userId).map((channel) => [channel.id, JSON.stringify(channel)])),
    categories: JSON.stringify(access.visibleCategories(userId)),
    permissions: JSON.stringify(permissions)
  };
  return permissions;
}

/** Who is in which call, as far as this member may see it. */
export async function sendVoiceParticipants(client: ClientConnection) {
  const users = new Map<string, Awaited<ReturnType<typeof getUserById>> | null>();
  for (const room of rooms.values()) {
    for (const id of room.peers.keys()) if (!users.has(id)) users.set(id, await getResolvedUser(id) || await getUserById(id) || null);
  }
  const access = await getAccess();
  const participants: Record<string, object[]> = {};
  const callStartTimes: Record<string, number> = {};
  for (const [channelId, room] of rooms) {
    if (!access.can(client.userId, channelId, 'view_channel')) continue;
    if (room.callStartedAt != null) callStartTimes[channelId] = room.callStartedAt;
    participants[channelId] = [...room.peers].flatMap(([id, peer]) => {
      const user = users.get(id);
      return user ? [{
        id, username: user.username, avatar_url: user.avatar_url, driver_avatar_url: user.driver_avatar_url,
        ...voiceState(peer)
      }] : [];
    });
  }
  client.ws.send(JSON.stringify({ type: 'voice_participants_list', payload: { participants, callStartTimes } }));
}

async function syncClients() {
  // First, so that clients know why they lose rights.
  await syncAllModeration();
  await syncAllCommunity();
  const access = await getAccess();
  const missingCalls: ClientConnection[] = [];
  const missingThreads = new Map<ClientConnection, string[]>();
  for (const client of connectionManager.getClients()) {
    const { userId, view } = client;
    if (!userId || !view || client.ws.readyState !== WebSocket.OPEN) continue;
    const send = (type: string, payload: object) => client.ws.send(JSON.stringify({ type, payload }));
    const channels = listedChannels(client, access, userId);
    const permissions = rememberView(client, access, userId);
    const added = channels.filter(({ id }) => !view.channels.has(id));
    if (client.view!.categories !== view.categories) send('categories_reordered', { categories: access.visibleCategories(userId) });
    if (client.view!.permissions !== view.permissions) send('channel_permissions', permissions);
    for (const id of view.channels.keys()) if (!client.view!.channels.has(id)) send('channel_deleted', { channel_id: id });
    for (const channel of added) send('channel_created', { channel });
    const edited = channels.some(({ id }) => view.channels.has(id) && view.channels.get(id) !== client.view!.channels.get(id));
    if (edited) send('channels_reordered', { channels });
    const withThreads = client.threads ? added.filter(({ type }) => hasThreads(type)) : [];
    if (withThreads.length) missingThreads.set(client, withThreads.map(({ id }) => id));
    if (added.some(({ type }) => type === 'voice' || type === 'drive')) missingCalls.push(client);
    sendRolePreview(client, access);
  }
  refreshWatchers();
  await enforceVoiceAccess(access);
  for (const client of missingCalls) await sendVoiceParticipants(client);
  for (const [client, channelIds] of missingThreads) await sendFollowedThreads(client, channelIds);
}

let running: Promise<void> | null = null;
let again = false;

/**
 * Brings every client up to date after a change of channels, categories, roles or overrides: channels appear, change
 * and disappear, and calls end for people who may no longer be in them. It runs by itself after every change, so
 * handlers send none of this. Await it to answer after everybody knows.
 */
export function syncAccess(): Promise<void> {
  again = true;
  running ??= (async () => {
    try {
      while (again) {
        again = false;
        await syncClients();
      }
    } finally {
      running = null;
    }
  })();
  return running;
}

onAccessChanged(() => { void syncAccess().catch((error) => console.error('Could not update channel access:', error)); });
