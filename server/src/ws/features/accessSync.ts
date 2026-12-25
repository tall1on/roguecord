import { WebSocket } from 'ws';
import { getAccess, onAccessChanged, type AccessSnapshot } from '../../access';
import { getUserById } from '../../models';
import { CHANNEL_PERMISSION_KEYS, PERMISSIONS_VERSION } from '../../permissions';
import { rooms } from '../../mediasoup';
import { connectionManager, type ClientConnection } from '../connectionManager';
import { getResolvedUser } from '../shared/members';
import { syncAllModeration } from './moderationSync';
import { enforceVoiceAccess } from './voice';

/** What one client may do per channel and category. Most of them are the same, so each distinct list is sent once. */
export function describePermissions(access: AccessSnapshot, userId: string) {
  const sets: string[][] = [];
  const known = new Map<string, number>();
  const add = (granted: ReadonlySet<string>) => {
    const list = CHANNEL_PERMISSION_KEYS.filter((key) => granted.has(key));
    const key = list.join();
    let index = known.get(key);
    if (index === undefined) {
      known.set(key, index = sets.length);
      sets.push(list);
    }
    return index;
  };
  const channels = Object.fromEntries(access.visibleChannels(userId).map(({ id }) => [id, add(access.channelPermissions(userId, id))]));
  const categories = Object.fromEntries(access.visibleCategories(userId).map(({ id }) => [id, add(access.categoryPermissions(userId, id))]));
  return { version: PERMISSIONS_VERSION, sets, channels, categories, uncategorized: add(access.categoryPermissions(userId, null)) };
}

/** Remembers what the client was told, so that later changes can be sent as differences. */
export function rememberView(client: ClientConnection, access: AccessSnapshot, userId: string) {
  const permissions = describePermissions(access, userId);
  client.view = {
    channels: new Map(access.visibleChannels(userId).map((channel) => [channel.id, JSON.stringify(channel)])),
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
        isMuted: peer.isMuted, isDeafened: peer.isDeafened
      }] : [];
    });
  }
  client.ws.send(JSON.stringify({ type: 'voice_participants_list', payload: { participants, callStartTimes } }));
}

async function syncClients() {
  // First, so that clients know why they lose rights.
  await syncAllModeration();
  const access = await getAccess();
  const missingCalls: ClientConnection[] = [];
  for (const client of connectionManager.getClients()) {
    const { userId, view } = client;
    if (!userId || !view || client.ws.readyState !== WebSocket.OPEN) continue;
    const send = (type: string, payload: object) => client.ws.send(JSON.stringify({ type, payload }));
    const channels = access.visibleChannels(userId);
    const permissions = rememberView(client, access, userId);
    const added = channels.filter(({ id }) => !view.channels.has(id));
    if (client.view!.categories !== view.categories) send('categories_reordered', { categories: access.visibleCategories(userId) });
    if (client.view!.permissions !== view.permissions) send('channel_permissions', permissions);
    for (const id of view.channels.keys()) if (!client.view!.channels.has(id)) send('channel_deleted', { channel_id: id });
    for (const channel of added) send('channel_created', { channel });
    const edited = channels.some(({ id }) => view.channels.has(id) && view.channels.get(id) !== client.view!.channels.get(id));
    if (edited) send('channels_reordered', { channels });
    if (added.some(({ type }) => type === 'voice' || type === 'drive')) missingCalls.push(client);
  }
  await enforceVoiceAccess(access);
  for (const client of missingCalls) await sendVoiceParticipants(client);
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
