import { db } from './db';
import { threadPermissions } from './channelRules';
import type { Category, Channel, ForumTag } from './models/channels';
import {
  ALL_USERS_ROLE_KEY,
  explainChannelPermissions,
  normalizeRoleKey,
  parseChannelPermissions,
  resolveChannelPermissions,
  resolveUserPermissions,
  rolesIncludeAdmin,
  TIMEOUT_PERMISSIONS,
  type OverrideSubject,
  type OverrideTarget,
  type PermissionOverride,
  type PermissionReason,
  type ServerPermission
} from './permissions';
import { findThread, threadsLoaded } from './threadIndex';

/** `until` is in milliseconds since 1970. */
export type MemberTimeout = { user_id: string; until: number; reason: string | null; moderator_user_id: string };

const limitToTimeout = (granted: Iterable<ServerPermission>): Set<ServerPermission> =>
  new Set([...granted].filter((permission) => TIMEOUT_PERMISSIONS.includes(permission)));

export type AccessRole = { id: string; key: string; name: string; permissions: string; position: number };

/** Who may do what where, as it was at one moment. Everything here answers without waiting. */
export class AccessSnapshot {
  private readonly byChannel = new Map<string, ReadonlySet<ServerPermission>>();
  private readonly byMember = new Map<string, ReadonlySet<ServerPermission>>();
  private readonly channelsById: Map<string, Channel>;

  constructor(
    readonly roles: readonly AccessRole[],
    readonly channels: readonly Channel[],
    readonly categories: readonly Category[],
    readonly overrides: readonly PermissionOverride[],
    private readonly assigned: ReadonlyMap<string, ReadonlySet<string>>,
    private readonly legacyRoles: ReadonlyMap<string, string>,
    readonly timeouts: ReadonlyMap<string, MemberTimeout> = new Map()
  ) {
    this.channelsById = new Map(channels.map((channel) => [channel.id, channel]));
  }

  /** A channel or a thread. A thread is not in `channels`, because there can be thousands. */
  channel(channelId: string): Channel | undefined {
    const channel = this.channelsById.get(channelId);
    if (channel) return channel;
    const thread = findThread(channelId);
    const parent = thread && this.channelsById.get(thread.parent_id);
    return parent && { ...parent, id: thread.id, name: thread.name, type: 'thread', topic: null, tag_required: 0, tags: undefined, parent_id: parent.id };
  }

  rolesOf(userId: string): AccessRole[] {
    const ids = this.assigned.get(userId);
    // Members without assigned roles can have one from before roles were a table.
    const legacy = ids?.size ? undefined : this.legacyRoles.get(userId);
    return this.roles.filter((role) => role.key === ALL_USERS_ROLE_KEY || ids?.has(role.id) || role.key === legacy);
  }

  /** The timeout a member is in. Admins are immune, also when they became one later. */
  timeoutOf(userId: string): MemberTimeout | null {
    const timeout = this.timeouts.get(userId);
    return timeout && !rolesIncludeAdmin(this.rolesOf(userId)) ? timeout : null;
  }

  /** Members who still have to accept the rules of the server. */
  newcomers: ReadonlySet<string> = new Set();

  /** Until they do, they can only read, like in a timeout. Never admins. */
  mustAcceptRules(userId: string): boolean {
    return this.newcomers.has(userId) && !rolesIncludeAdmin(this.rolesOf(userId));
  }

  /** Whether a member keeps their roles but not their rights. */
  isLimited(userId: string): boolean {
    return this.timeoutOf(userId) !== null || this.mustAcceptRules(userId);
  }

  /** Why a limited member cannot do something that needs no right, or null. */
  limitProblem(userId: string): string | null {
    if (this.timeoutOf(userId)) return 'You are timed out';
    return this.mustAcceptRules(userId) ? 'Accept the rules of this server first' : null;
  }

  /** Permissions on the whole server, without any overrides. */
  serverPermissions(userId: string): ReadonlySet<ServerPermission> {
    let granted = this.byMember.get(userId);
    if (!granted) {
      granted = new Set(resolveUserPermissions(this.rolesOf(userId)));
      if (this.isLimited(userId)) granted = limitToTimeout(granted);
      this.byMember.set(userId, granted);
    }
    return granted;
  }

  /** Permissions in a channel or thread. A channel that does not exist grants nothing. */
  channelPermissions(userId: string, channelId: string): ReadonlySet<ServerPermission> {
    return this.inPlace(channelId, (channel) => this.resolve(userId, channel)) ?? new Set();
  }

  /** Permissions a new channel in this category would have. Null is the part without a category. */
  categoryPermissions(userId: string, categoryId: string | null): ReadonlySet<ServerPermission> {
    return this.resolve(userId, { id: '', category_id: categoryId });
  }

  can(userId: string | undefined, channelId: string, permission: ServerPermission): boolean {
    return !!userId && this.channelPermissions(userId, channelId).has(permission);
  }

  /** Whether links of this author show a preview. The server's own accounts always may. A timeout changes nothing in old messages. */
  embedsLinksOf(author: { id: string; role?: string | null }, channelId: string): boolean {
    if (author.role === 'system' || author.role === 'bot') return true;
    return !!this.inPlace(channelId, (channel) => this.isLimited(author.id) ? this.withoutTimeout(author.id, channel) : this.resolve(author.id, channel))?.has('embed_links');
  }

  /** For a thread this explains its channel, which decides about it. */
  explain(userId: string, channelId: string): Map<ServerPermission, PermissionReason> | null {
    const channel = this.channelsById.get(findThread(channelId)?.parent_id ?? channelId);
    if (!channel) return null;
    const reasons = explainChannelPermissions({ userId, roles: this.rolesOf(userId), channel, overrides: this.overrides });
    if (this.isLimited(userId)) {
      const by = this.timeoutOf(userId) ? 'timeout' : 'rules';
      for (const [permission, { granted }] of reasons) {
        if (granted && !TIMEOUT_PERMISSIONS.includes(permission)) reasons.set(permission, { granted: false, by });
      }
    }
    return reasons;
  }

  visibleChannels(userId: string): Channel[] {
    return this.channels.filter((channel) => this.can(userId, channel.id, 'view_channel'));
  }

  /** Categories with something to see in them, and those the member could see a channel in. */
  visibleCategories(userId: string): Category[] {
    const used = new Set(this.visibleChannels(userId).map((channel) => channel.category_id));
    return this.categories.filter(({ id }) => used.has(id) || this.categoryPermissions(userId, id).has('view_channel'));
  }

  /** The one place where a thread gets its rights: those of its channel, and none without it. */
  private inPlace(channelId: string, resolve: (channel: Channel) => ReadonlySet<ServerPermission>): ReadonlySet<ServerPermission> | null {
    const thread = findThread(channelId);
    const channel = this.channelsById.get(thread?.parent_id ?? channelId);
    if (!channel) return null;
    return thread ? threadPermissions(resolve(channel), thread) : resolve(channel);
  }

  private resolve(userId: string, channel: { id: string; category_id: string | null }): ReadonlySet<ServerPermission> {
    const key = `${userId} ${channel.id || `category:${channel.category_id}`}`;
    let granted = this.byChannel.get(key);
    if (!granted) {
      granted = this.withoutTimeout(userId, channel);
      if (this.isLimited(userId)) granted = limitToTimeout(granted);
      this.byChannel.set(key, granted);
    }
    return granted;
  }

  private withoutTimeout(userId: string, channel: { id: string; category_id: string | null }): ReadonlySet<ServerPermission> {
    return resolveChannelPermissions({ userId, roles: this.rolesOf(userId), channel, overrides: this.overrides });
  }
}

export const mapOverrideRow = (row: Record<string, unknown>): PermissionOverride => ({
  target_type: row.target_type as OverrideTarget,
  target_id: String(row.target_id),
  subject_type: row.subject_type as OverrideSubject,
  subject_id: String(row.subject_id),
  allow: parseChannelPermissions(row.allow),
  deny: parseChannelPermissions(row.deny)
});

const MAX_TIMER_MS = 2 ** 31 - 1;
let expiry: NodeJS.Timeout | undefined;

/** Timers cannot run for longer than 24 days. One that fires early only loads the same again and sets the next. */
function endTimeoutsOnTime(timeouts: readonly MemberTimeout[]) {
  clearTimeout(expiry);
  if (!timeouts.length) return;
  const next = Math.min(...timeouts.map(({ until }) => until)) - Date.now();
  expiry = setTimeout(invalidateAccess, Math.min(Math.max(next, 1), MAX_TIMER_MS));
  expiry.unref();
}

async function load(): Promise<AccessSnapshot> {
  await threadsLoaded();
  const roles = await db.all<AccessRole>('SELECT id, key, name, permissions, position FROM server_roles WHERE server_id = (SELECT id FROM servers LIMIT 1)');
  const channels = await db.all<Channel>("SELECT * FROM channels WHERE type <> 'thread' ORDER BY COALESCE(category_id, id) ASC, position ASC, name COLLATE NOCASE ASC");
  const forums = new Map(channels.filter(({ type }) => type === 'forum').map((channel) => [channel.id, channel.tags = [] as ForumTag[]]));
  if (forums.size) {
    for (const { channel_id, ...tag } of await db.all<ForumTag & { channel_id: string }>('SELECT channel_id, id, name, emoji FROM forum_tags ORDER BY position')) {
      forums.get(channel_id)?.push(tag);
    }
  }
  const categories = await db.all<Category>('SELECT id, name, position FROM categories ORDER BY position ASC');
  const overrides = await db.all<Record<string, unknown>>('SELECT * FROM channel_permission_overrides');
  const members = await db.all<{ user_id: string; server_role_id: string }>('SELECT user_id, server_role_id FROM user_server_roles');
  const legacy = await db.all<{ id: string; role: string }>("SELECT id, role FROM users WHERE role IS NOT NULL AND lower(trim(role)) <> 'user'");
  const timeouts = await db.all<MemberTimeout>('SELECT user_id, until, reason, moderator_user_id FROM member_timeouts WHERE until > ?', [Date.now()]);
  endTimeoutsOnTime(timeouts);
  const assigned = new Map<string, Set<string>>();
  for (const { user_id, server_role_id } of members) {
    const ids = assigned.get(user_id);
    if (ids) ids.add(server_role_id);
    else assigned.set(user_id, new Set([server_role_id]));
  }
  return new AccessSnapshot(roles.map((role) => ({ ...role, key: normalizeRoleKey(role.key) })), channels, categories,
    overrides.map(mapOverrideRow), assigned, new Map(legacy.map(({ id, role }) => [id, normalizeRoleKey(role)])),
    new Map(timeouts.map((timeout) => [timeout.user_id, timeout])));
}

const loadNewcomers = async (): Promise<ReadonlySet<string>> =>
  new Set((await db.all<{ user_id: string }>("SELECT user_id FROM member_steps WHERE step = 'rules'")).map(({ user_id }) => user_id));

let version = 0;
let current: AccessSnapshot | null = null;
let loading: Promise<AccessSnapshot> | null = null;
let changed: (() => void) | null = null;

/** The snapshot if it is up to date, for code that must not wait. */
export const currentAccess = (): AccessSnapshot | null => current;

export function getAccess(): Promise<AccessSnapshot> {
  if (current) return Promise.resolve(current);
  loading ??= (async () => {
    try {
      for (;;) {
        const started = version;
        const snapshot = await load();
        snapshot.newcomers = await loadNewcomers();
        // Something changed while loading, so parts of this can be old.
        if (started === version) return current = snapshot;
      }
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Call after every write to roles, their members, channels, categories, overrides, timeouts or `member_steps`. */
export function invalidateAccess(): void {
  version++;
  current = null;
  changed?.();
}

/** Runs after each invalidation. There is one listener: the one that tells the clients. */
export function onAccessChanged(listener: () => void): void {
  changed = listener;
}
