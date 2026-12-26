import { WebSocket } from 'ws';
import { getAccess, type AccessSnapshot } from '../access';
import { withThreadSettings } from '../channelRules';
import { findMentions, parseMessageText, type TextNode } from '../messageText';
import { getChannelUnreadStatesForUser, getNotificationSettings, getServer, getServerRoles, getUserById, type Message } from '../models';
import { mentionsUser, nextUnmute, resolveNotifications, wantsNotification, type NotificationSetting } from '../notificationRules';
import { embedText, type RichEmbed } from '../messages/richEmbeds';
import { plainTextOf, type MentionNames } from '../plainText';
import { memberStateChanged, serverLookChanged, threadFollowed } from '../signals';
import { findThread, isFollowing } from '../threadIndex';
import { connectionManager, type ClientConnection } from './connectionManager';
import { channelEvents } from './shared/channelAccess';
import { broadcastPresenceUpdate } from './shared/members';

const REFRESH_DELAY_MS = 250;
const MAX_TIMER_MS = 2 ** 31 - 1;
const MAX_PREVIEW = 200;

/** What a member would see on this server, kept while one of their apps watches it. */
type Watcher = {
  userId: string;
  clients: Set<ClientConnection>;
  unread: Set<string>;
  mentions: Map<string, number>;
  settings: NotificationSetting[];
  doNotDisturb: boolean;
  look: object;
  /** Null until everything was read once. */
  sent: string | null;
  loading: boolean;
  stale: boolean;
  timer?: NodeJS.Timeout;
  unmuteTimer?: NodeJS.Timeout;
};

type NewMessage = Pick<Message, 'id' | 'channel_id' | 'user_id' | 'content'> & {
  user?: { username?: string; is_bot?: boolean };
  webhook?: { name: string };
  rich_embeds?: RichEmbed[];
  mentions?: { users: string[]; roles: string[]; everyone: boolean };
};

const watchers = new Map<string, Watcher>();

const send = (client: ClientConnection, data: string) => {
  if (client.ws.readyState === WebSocket.OPEN) client.ws.send(data);
};

/** What counts in a channel. A thread follows its channel where nothing else is set. */
function settingsIn(settings: readonly NotificationSetting[], channelId: string, now: number) {
  const thread = findThread(channelId);
  return resolveNotifications(thread ? withThreadSettings(settings, channelId, thread.parent_id, now) : settings, channelId, now);
}

/** Threads count for those who follow them, if one of their apps can show them. */
const isWatched = ({ userId, clients }: Watcher, channelId: string) =>
  !findThread(channelId) || (isFollowing(userId, channelId) && [...clients].some((client) => client.threads));

function announce(watcher: Watcher) {
  const now = Date.now();
  let mentions = 0;
  for (const count of watcher.mentions.values()) mentions += count;
  const unread = [...watcher.unread].some((id) => !settingsIn(watcher.settings, id, now).muted);
  const data = JSON.stringify({ type: 'dm:watch_state', payload: { server: watcher.look, unread, mentions } });
  if (data === watcher.sent) return;
  watcher.sent = data;
  for (const client of watcher.clients) send(client, data);
}

async function refresh(watcher: Watcher) {
  if (watcher.loading) {
    watcher.stale = true;
    return;
  }
  watcher.loading = true;
  try {
    do {
      watcher.stale = false;
      const { userId } = watcher;
      const access = await getAccess();
      const states = (await getChannelUnreadStatesForUser(userId)).filter(({ channel_id }) => access.can(userId, channel_id, 'view_channel') && isWatched(watcher, channel_id));
      const settings = await getNotificationSettings(userId);
      const user = await getUserById(userId);
      const server = await getServer();
      // Something changed while reading, so parts of this can be old.
      if (watcher.stale) continue;
      watcher.unread = new Set(states.filter(({ unread }) => unread).map(({ channel_id }) => channel_id));
      watcher.mentions = new Map(states.filter(({ mention_message_ids }) => mention_message_ids.length)
        .map(({ channel_id, mention_message_ids }) => [channel_id, mention_message_ids.length]));
      watcher.settings = settings;
      watcher.doNotDisturb = user?.presence_status === 'dnd';
      watcher.look = { id: server?.id, title: server?.title, iconPath: server?.iconPath ?? null, updatedAt: server?.updatedAt ?? null, tag: server?.tag ?? null };
    } while (watcher.stale);
  } finally {
    watcher.loading = false;
  }
  if (!watchers.has(watcher.userId)) return;
  clearTimeout(watcher.unmuteTimer);
  const unmute = nextUnmute(watcher.settings, Date.now());
  if (unmute !== null) {
    watcher.unmuteTimer = setTimeout(() => refreshSoon(watcher), Math.min(unmute - Date.now() + 50, MAX_TIMER_MS));
    watcher.unmuteTimer.unref();
  }
  announce(watcher);
}

/** Many changes come together, such as when channels are read one after another. */
function refreshSoon(watcher: Watcher) {
  if (watcher.timer) return;
  watcher.timer = setTimeout(() => {
    watcher.timer = undefined;
    refresh(watcher).catch((error) => console.error('Could not update what a member has not read:', error));
  }, REFRESH_DELAY_MS);
  watcher.timer.unref();
}

export const refreshWatchers = () => { for (const watcher of watchers.values()) refreshSoon(watcher); };

/** For an app that shows this server in its list, but has another one open. */
export async function startWatching(client: ClientConnection, userId: string) {
  if (client.watcherId) return;
  const wasOnline = connectionManager.isUserOnline(userId);
  client.watcherId = userId;
  let watcher = watchers.get(userId);
  if (watcher) {
    watcher.clients.add(client);
    if (watcher.sent !== null) send(client, watcher.sent);
    if (client.threads) refreshSoon(watcher);
  } else {
    watcher = {
      userId, clients: new Set([client]), unread: new Set(), mentions: new Map(), settings: [], doNotDisturb: false, look: {}, sent: null, loading: false, stale: false
    };
    watchers.set(userId, watcher);
    await refresh(watcher);
  }
  if (!wasOnline) await broadcastPresenceUpdate(userId);
}

export function stopWatching(client: ClientConnection) {
  const { watcherId } = client;
  if (!watcherId) return;
  client.watcherId = undefined;
  const watcher = watchers.get(watcherId);
  watcher?.clients.delete(client);
  if (watcher && !watcher.clients.size) {
    watchers.delete(watcherId);
    clearTimeout(watcher.timer);
    clearTimeout(watcher.unmuteTimer);
  }
  if (!connectionManager.isUserOnline(watcherId, client)) {
    broadcastPresenceUpdate(watcherId).catch((error) => console.error('Could not announce a disconnect:', error));
  }
}

/** Without channels, because not everybody may know their names. */
async function namesIn(nodes: readonly TextNode[]): Promise<MentionNames> {
  const { users, roles } = findMentions(nodes);
  const names: MentionNames = { users: new Map(), roles: new Map(), channels: new Map() };
  for (const id of [...users].slice(0, 20)) {
    const user = await getUserById(id);
    if (user) names.users.set(id, { name: user.username, color: null });
  }
  const serverId = roles.size ? (await getServer())?.id : undefined;
  if (serverId) for (const { id, name } of await getServerRoles(serverId)) if (roles.has(id)) names.roles.set(id, { name, color: null });
  return names;
}

async function notify(targets: { watcher: Watcher; mention: boolean }[], message: NewMessage, access: AccessSnapshot) {
  const nodes = parseMessageText(message.content || embedText(message.rich_embeds ?? []));
  const names = await namesIn(nodes);
  const linked = [...findMentions(nodes).channels].flatMap((id) => access.channel(id) ?? []);
  for (const { watcher, mention } of targets) {
    const channels = new Map(linked.filter(({ id }) => access.can(watcher.userId, id, 'view_channel')).map(({ id, name }) => [id, name]));
    const text = plainTextOf(nodes, { ...names, channels }, { preview: true });
    const data = JSON.stringify({
      type: 'dm:watch_message',
      payload: {
        id: message.id,
        channel_id: message.channel_id,
        channel: access.channel(message.channel_id)?.name ?? '',
        author: message.webhook ? `${message.webhook.name} [WEBHOOK]` : `${message.user?.username ?? 'Somebody'}${message.user?.is_bot ? ' [BOT]' : ''}`,
        text: text.length > MAX_PREVIEW ? `${text.slice(0, MAX_PREVIEW)}…` : text,
        mention
      }
    });
    const isThread = !!findThread(message.channel_id);
    for (const client of watcher.clients) if (!isThread || client.threads) send(client, data);
  }
}

function countMessage(message: NewMessage, access: AccessSnapshot) {
  const now = Date.now();
  const targets: { watcher: Watcher; mention: boolean }[] = [];
  for (const watcher of watchers.values()) {
    const { userId, settings } = watcher;
    if (userId === message.user_id || !access.can(userId, message.channel_id, 'view_channel') || !isWatched(watcher, message.channel_id)) continue;
    if (watcher.loading) watcher.stale = true;
    if (watcher.sent === null) continue;
    const user = { id: userId, role_ids: access.rolesOf(userId).map(({ id }) => id) };
    const mention = mentionsUser(message, user);
    watcher.unread.add(message.channel_id);
    if (mention) watcher.mentions.set(message.channel_id, (watcher.mentions.get(message.channel_id) ?? 0) + 1);
    announce(watcher);
    if (!watcher.doNotDisturb && wantsNotification(message, user, settingsIn(settings, message.channel_id, now))) targets.push({ watcher, mention });
  }
  if (targets.length) notify(targets, message, access).catch((error) => console.error('Could not announce a message to other apps:', error));
}

/** Tells apps that show another server about an event these members are interested in. */
export function announceEvent(userIds: ReadonlySet<string>, event: { channel_id: string | null } & Record<string, unknown>) {
  const now = Date.now();
  const data = JSON.stringify({ type: 'dm:watch_event', payload: event });
  for (const { userId, clients, settings, doNotDisturb, sent } of watchers.values()) {
    if (!userIds.has(userId) || doNotDisturb || sent === null) continue;
    const { muted, level } = resolveNotifications(settings, event.channel_id ?? '', now);
    if (!muted && level !== 'none') for (const client of clients) send(client, data);
  }
}

channelEvents.on(({ access, channelId, message: { type, payload } }) => {
  if (!watchers.size) return;
  if (type === 'new_message') countMessage(payload.message, access);
  // What was deleted or changed may have been unread.
  else if (type === 'message_deleted' || type === 'messages_deleted' || type === 'message_updated') {
    for (const watcher of watchers.values()) if (watcher.loading || watcher.unread.has(channelId)) refreshSoon(watcher);
  }
});
memberStateChanged.on((userId) => {
  const watcher = watchers.get(userId);
  if (watcher) refreshSoon(watcher);
});
serverLookChanged.on(refreshWatchers);
threadFollowed.on(({ userIds, following }) => { if (!following) for (const id of userIds) memberStateChanged.emit(id); });
