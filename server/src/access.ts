import { db } from './db';
import type { Category, Channel } from './models/channels';
import {
  ALL_USERS_ROLE_KEY,
  explainChannelPermissions,
  normalizeRoleKey,
  parseChannelPermissions,
  resolveChannelPermissions,
  resolveUserPermissions,
  type OverrideSubject,
  type OverrideTarget,
  type PermissionOverride,
  type PermissionReason,
  type ServerPermission
} from './permissions';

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
    private readonly legacyRoles: ReadonlyMap<string, string>
  ) {
    this.channelsById = new Map(channels.map((channel) => [channel.id, channel]));
  }

  channel(channelId: string): Channel | undefined {
    return this.channelsById.get(channelId);
  }

  rolesOf(userId: string): AccessRole[] {
    const ids = this.assigned.get(userId);
    // Members without assigned roles can have one from before roles were a table.
    const legacy = ids?.size ? undefined : this.legacyRoles.get(userId);
    return this.roles.filter((role) => role.key === ALL_USERS_ROLE_KEY || ids?.has(role.id) || role.key === legacy);
  }

  /** Permissions on the whole server, without any overrides. */
  serverPermissions(userId: string): ReadonlySet<ServerPermission> {
    let granted = this.byMember.get(userId);
    if (!granted) this.byMember.set(userId, granted = new Set(resolveUserPermissions(this.rolesOf(userId))));
    return granted;
  }

  /** Permissions in a channel. A channel that does not exist grants nothing. */
  channelPermissions(userId: string, channelId: string): ReadonlySet<ServerPermission> {
    const channel = this.channelsById.get(channelId);
    return channel ? this.resolve(userId, channel) : new Set();
  }

  /** Permissions a new channel in this category would have. Null is the part without a category. */
  categoryPermissions(userId: string, categoryId: string | null): ReadonlySet<ServerPermission> {
    return this.resolve(userId, { id: '', category_id: categoryId });
  }

  can(userId: string | undefined, channelId: string, permission: ServerPermission): boolean {
    return !!userId && this.channelPermissions(userId, channelId).has(permission);
  }

  /** Whether links of this author show a preview. The server's own accounts always may. */
  embedsLinksOf(author: { id: string; role?: string | null }, channelId: string): boolean {
    return author.role === 'system' || author.role === 'bot' || this.can(author.id, channelId, 'embed_links');
  }

  explain(userId: string, channelId: string): Map<ServerPermission, PermissionReason> | null {
    const channel = this.channelsById.get(channelId);
    return channel ? explainChannelPermissions({ userId, roles: this.rolesOf(userId), channel, overrides: this.overrides }) : null;
  }

  visibleChannels(userId: string): Channel[] {
    return this.channels.filter((channel) => this.can(userId, channel.id, 'view_channel'));
  }

  /** Categories with something to see in them, and those the member could see a channel in. */
  visibleCategories(userId: string): Category[] {
    const used = new Set(this.visibleChannels(userId).map((channel) => channel.category_id));
    return this.categories.filter(({ id }) => used.has(id) || this.categoryPermissions(userId, id).has('view_channel'));
  }

  private resolve(userId: string, channel: { id: string; category_id: string | null }): ReadonlySet<ServerPermission> {
    const key = `${userId} ${channel.id || `category:${channel.category_id}`}`;
    let granted = this.byChannel.get(key);
    if (!granted) {
      granted = resolveChannelPermissions({ userId, roles: this.rolesOf(userId), channel, overrides: this.overrides });
      this.byChannel.set(key, granted);
    }
    return granted;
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

async function load(): Promise<AccessSnapshot> {
  const roles = await db.all<AccessRole>('SELECT id, key, name, permissions, position FROM server_roles WHERE server_id = (SELECT id FROM servers LIMIT 1)');
  const channels = await db.all<Channel>('SELECT * FROM channels ORDER BY COALESCE(category_id, id) ASC, position ASC, name COLLATE NOCASE ASC');
  const categories = await db.all<Category>('SELECT id, name, position FROM categories ORDER BY position ASC');
  const overrides = await db.all<Record<string, unknown>>('SELECT * FROM channel_permission_overrides');
  const members = await db.all<{ user_id: string; server_role_id: string }>('SELECT user_id, server_role_id FROM user_server_roles');
  const legacy = await db.all<{ id: string; role: string }>("SELECT id, role FROM users WHERE role IS NOT NULL AND lower(trim(role)) <> 'user'");
  const assigned = new Map<string, Set<string>>();
  for (const { user_id, server_role_id } of members) {
    const ids = assigned.get(user_id);
    if (ids) ids.add(server_role_id);
    else assigned.set(user_id, new Set([server_role_id]));
  }
  return new AccessSnapshot(roles.map((role) => ({ ...role, key: normalizeRoleKey(role.key) })), channels, categories,
    overrides.map(mapOverrideRow), assigned, new Map(legacy.map(({ id, role }) => [id, normalizeRoleKey(role)])));
}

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
        // Something changed while loading, so parts of this can be old.
        if (started === version) return current = snapshot;
      }
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Call after every write to roles, their members, channels, categories or overrides. */
export function invalidateAccess(): void {
  version++;
  current = null;
  changed?.();
}

/** Runs after each invalidation. There is one listener: the one that tells the clients. */
export function onAccessChanged(listener: () => void): void {
  changed = listener;
}
