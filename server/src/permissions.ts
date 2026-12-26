/**
 * Roles, permissions and channel overrides. This file has no imports on purpose:
 * the client uses it too, so both sides always come to the same answer.
 */

export type ServerPermissionCategory = 'administration' | 'moderation' | 'content' | 'voice';

export const SERVER_PERMISSION_CATEGORY_LABELS: Record<ServerPermissionCategory, string> = {
  administration: 'Administration',
  moderation: 'Moderation',
  content: 'Channels & Messages',
  voice: 'Voice'
};

type Definition = {
  label: string;
  description: string;
  category: ServerPermissionCategory;
  /** Can be allowed or denied per category and channel. */
  channel?: true;
  /** What everybody could do before permissions existed for it. */
  everyone?: true;
};

const definitions = {
  manage_server_settings: { category: 'administration', label: 'Manage server settings', description: 'Update server overview settings such as title, icon, rules channel, and welcome channel.' },
  manage_storage_settings: { category: 'administration', label: 'Manage storage settings', description: 'View, test, and update local or S3-compatible storage configuration.' },
  manage_roles: { category: 'administration', label: 'Manage roles', description: 'Create roles, edit lower roles, reorder lower roles, assign manageable roles to lower members, and create privilege keys for them.' },
  manage_invites: { category: 'administration', label: 'Manage invites', description: 'See and revoke the invites of everybody.' },
  manage_expressions: { category: 'administration', label: 'Manage emoji, stickers and sounds', description: 'Upload them, and change or delete their own and those of lower members.' },
  manage_bots: { category: 'administration', label: 'Manage bots', description: 'Create bots, change them, and make new tokens for them.' },
  view_audit_log: { category: 'administration', label: 'View audit log', description: 'See who changed what on this server.' },
  manage_automod: { category: 'administration', label: 'Manage AutoMod', description: 'Edit the rules that check messages and names of everybody except admins and those who manage messages, and pause joining.' },

  kick_members: { category: 'moderation', label: 'Kick members', description: 'Kick lower members and optionally remove their message history.' },
  ban_members: { category: 'moderation', label: 'Ban members', description: 'Ban lower members, see the ban list, and lift bans.' },
  timeout_members: { category: 'moderation', label: 'Time out members', description: 'Stop lower members from writing, reacting and speaking for a while.' },
  manage_nicknames: { category: 'moderation', label: 'Manage nicknames', description: 'Change the nicknames of lower members.' },
  view_member_ips: { category: 'moderation', label: 'View IP addresses', description: 'See the last IP address of members.' },
  manage_messages: { category: 'moderation', channel: true, label: 'Manage messages', description: 'Delete and pin messages posted by other users while preserving self-delete for everyone.' },
  manage_events: { category: 'moderation', label: 'Manage events', description: 'Create events, and change, end or cancel those of lower members.' },

  view_channel: { category: 'content', channel: true, everyone: true, label: 'View channels', description: 'See the channel and everything in it. Without it, the channel does not exist for them.' },
  manage_channels: { category: 'content', channel: true, label: 'Manage channels', description: 'Create, edit, delete, and reorder channels and categories, and edit their permissions.' },
  read_message_history: { category: 'content', channel: true, everyone: true, label: 'Read message history', description: 'Read messages that were sent before they opened the channel.' },
  send_messages: { category: 'content', channel: true, everyone: true, label: 'Send messages', description: 'Write in text channels.' },
  attach_files: { category: 'content', channel: true, everyone: true, label: 'Attach files', description: 'Send images and other files in text channels.' },
  embed_links: { category: 'content', channel: true, everyone: true, label: 'Embed links', description: 'Links they send show a preview.' },
  add_reactions: { category: 'content', channel: true, everyone: true, label: 'Add reactions', description: 'React to messages.' },
  mention_everyone: { category: 'content', channel: true, label: 'Mention everyone and roles', description: 'Notify everybody with @everyone or @here, or all members of a role.' },
  create_polls: { category: 'content', channel: true, everyone: true, label: 'Create polls', description: 'Ask everybody in a text channel to vote.' },
  bypass_slowmode: { category: 'content', channel: true, label: 'Bypass slowmode', description: 'Write without waiting in channels with slowmode.' },
  create_threads: { category: 'content', channel: true, everyone: true, label: 'Create threads', description: 'Start threads in text channels and posts in forums.' },
  send_messages_in_threads: { category: 'content', channel: true, everyone: true, label: 'Send messages in threads', description: 'Write in the threads of a channel and the posts of a forum.' },
  manage_threads: { category: 'moderation', channel: true, label: 'Manage threads', description: 'Rename, archive, lock, pin and delete the threads of lower members.' },
  manage_webhooks: { category: 'content', channel: true, label: 'Manage webhooks', description: 'Create addresses that other programs use to post in the channel.' },
  send_rss_messages: { category: 'content', channel: true, label: 'Send RSS-channel messages', description: 'Post manually in RSS channels, which are otherwise read-only.' },
  manage_folder_files: { category: 'content', channel: true, label: 'Manage folder files', description: 'Upload and delete files in folder channels.' },
  create_invites: { category: 'content', everyone: true, label: 'Create invites', description: 'Invite other people to this server.' },
  change_nickname: { category: 'content', everyone: true, label: 'Change own nickname', description: 'Choose a nickname for this server.' },
  create_events: { category: 'content', label: 'Create events', description: 'Plan events, and change and cancel their own.' },

  connect: { category: 'voice', channel: true, everyone: true, label: 'Connect', description: 'Join voice and drive channels.' },
  speak: { category: 'voice', channel: true, everyone: true, label: 'Speak', description: 'Talk in voice and drive channels.' },
  stream_video: { category: 'voice', channel: true, everyone: true, label: 'Share camera', description: 'Turn on the camera in voice and drive channels.' },
  share_screen: { category: 'voice', channel: true, everyone: true, label: 'Share screen', description: 'Share the screen and its sound in voice channels.' },
  use_voice_activity: { category: 'voice', channel: true, everyone: true, label: 'Use voice activity', description: 'Talk without push to talk.' },
  whisper: { category: 'voice', channel: true, everyone: true, label: 'Whisper', description: 'Talk to chosen people or channels only.' },
  use_soundboard: { category: 'voice', channel: true, everyone: true, label: 'Use soundboard', description: 'Play sounds of this server for everybody in a voice channel.' },
  priority_speaker: { category: 'voice', channel: true, label: 'Priority speaker', description: 'Others get quieter while they talk.' },
  mute_members: { category: 'voice', channel: true, label: 'Mute members', description: 'Mute other members in voice channels for everybody.' },
  deafen_members: { category: 'voice', channel: true, label: 'Deafen members', description: 'Stop other members from hearing a voice channel.' },
  move_members: { category: 'voice', channel: true, label: 'Move members', description: 'Move members between voice channels or disconnect them.' },
  bypass_voice_limits: { category: 'voice', channel: true, label: 'Bypass voice limits', description: 'Join full channels and channels with a password.' },
  create_temporary_channels: { category: 'voice', channel: true, label: 'Create temporary channels', description: 'Create own voice channels that disappear when they are empty.' }
} satisfies Record<string, Definition>;

export type ServerPermission = keyof typeof definitions;

export const SERVER_PERMISSION_KEYS = Object.keys(definitions) as ServerPermission[];
export const ALL_SERVER_PERMISSIONS: ServerPermission[] = [...SERVER_PERMISSION_KEYS];

const withFlag = (flag: 'channel' | 'everyone') => SERVER_PERMISSION_KEYS.filter((key) => (definitions[key] as Definition)[flag]);
/** Permissions that overrides of a category or channel can change. */
export const CHANNEL_PERMISSION_KEYS = withFlag('channel');
/** What the role of all members starts with. Matches what everybody could do before. */
export const DEFAULT_MEMBER_PERMISSIONS = withFlag('everyone');

export type ServerPermissionMetadata = {
  key: ServerPermission;
  label: string;
  description: string;
  category: ServerPermissionCategory;
  channel: boolean;
};

export const SERVER_PERMISSION_METADATA: ServerPermissionMetadata[] = SERVER_PERMISSION_KEYS.map((key) => {
  const { label, description, category, channel }: Definition = definitions[key];
  return { key, label, description, category, channel: channel === true };
});

/** Tells clients that members' own abilities are real permissions here. Older servers do not send it. */
export const PERMISSIONS_VERSION = 2;

export const ALL_USERS_ROLE_KEY = 'all_users';
export const ADMIN_ROLE_KEY = 'admin';

export type PermissionRoleLike = {
  key?: string | null;
  permissions?: readonly string[] | string | null;
  position?: number | null;
};

const SUPPORTED_PERMISSION_SET = new Set<string>(SERVER_PERMISSION_KEYS);
const CHANNEL_PERMISSION_SET = new Set<string>(CHANNEL_PERMISSION_KEYS);

/** Permissions that were split. Older servers, clients and databases still use these names. */
const MODERATE_MEMBERS: ServerPermission[] = ['kick_members', 'ban_members', 'timeout_members', 'view_member_ips'];
const SPLIT_PERMISSIONS = new Map<string, ServerPermission[]>([['moderate_members', MODERATE_MEMBERS]]);

const LEGACY_MODERATOR: ServerPermission[] = [...MODERATE_MEMBERS, 'send_rss_messages'];
const LEGACY_ROLE_PERMISSION_MAP: Record<string, ServerPermission[]> = {
  owner: [...LEGACY_MODERATOR, 'manage_messages', 'manage_folder_files'],
  mod: LEGACY_MODERATOR,
  moderator: LEGACY_MODERATOR
};

export const LEGACY_SERVER_ROLE_KEYS = Object.freeze(Object.keys(LEGACY_ROLE_PERMISSION_MAP));

export const normalizeRoleKey = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
};

export const isAdminRoleKey = (key: unknown): boolean => normalizeRoleKey(key) === ADMIN_ROLE_KEY;

export const isAllUsersRoleKey = (key: unknown): boolean => normalizeRoleKey(key) === ALL_USERS_ROLE_KEY;

export const isSupportedServerPermission = (value: unknown): value is ServerPermission => {
  return typeof value === 'string' && SUPPORTED_PERMISSION_SET.has(value);
};

const parsePermissionsJson = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
};

export const parseServerPermissions = (value: unknown): ServerPermission[] => {
  const rawPermissions = typeof value === 'string'
    ? parsePermissionsJson(value)
    : value;

  if (!Array.isArray(rawPermissions)) {
    return [];
  }

  const requestedPermissions = new Set(
    rawPermissions
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .flatMap((entry) => SPLIT_PERMISSIONS.get(entry) ?? [entry])
  );

  return SERVER_PERMISSION_KEYS.filter((permission) => requestedPermissions.has(permission));
};

export const parseChannelPermissions = (value: unknown): ServerPermission[] =>
  parseServerPermissions(value).filter((permission) => CHANNEL_PERMISSION_SET.has(permission));

export const getLegacyRolePermissions = (key: unknown): ServerPermission[] => {
  return [...(LEGACY_ROLE_PERMISSION_MAP[normalizeRoleKey(key)] || [])];
};

export const getDefaultPermissionsForRoleKey = (key: unknown): ServerPermission[] => {
  const normalizedKey = normalizeRoleKey(key);
  if (normalizedKey === ADMIN_ROLE_KEY) {
    return [...ALL_SERVER_PERMISSIONS];
  }
  if (normalizedKey === ALL_USERS_ROLE_KEY) {
    return [...DEFAULT_MEMBER_PERMISSIONS];
  }
  return getLegacyRolePermissions(normalizedKey);
};

export const normalizeServerRolePermissions = (
  key: unknown,
  permissions: unknown,
  options: { fallbackToLegacy?: boolean } = {}
): ServerPermission[] => {
  const normalizedKey = normalizeRoleKey(key);
  if (normalizedKey === ADMIN_ROLE_KEY) {
    return [...ALL_SERVER_PERMISSIONS];
  }

  const parsedPermissions = parseServerPermissions(permissions);
  if (parsedPermissions.length > 0 || !options.fallbackToLegacy) {
    return parsedPermissions;
  }

  return getLegacyRolePermissions(normalizedKey);
};

export const serializeServerRolePermissions = (
  key: unknown,
  permissions: unknown,
  options: { fallbackToLegacy?: boolean } = {}
): string => {
  return JSON.stringify(normalizeServerRolePermissions(key, permissions, options));
};

export const resolveRolePermissions = (role: PermissionRoleLike): ServerPermission[] => {
  return normalizeServerRolePermissions(role.key, role.permissions, { fallbackToLegacy: true });
};

export const roleHasPermission = (role: PermissionRoleLike, permission: ServerPermission): boolean => {
  if (isAdminRoleKey(role.key)) {
    return true;
  }
  return resolveRolePermissions(role).includes(permission);
};

export const rolesIncludeAdmin = (roles: readonly PermissionRoleLike[]): boolean => {
  return roles.some((role) => isAdminRoleKey(role.key));
};

export const resolveUserPermissions = (roles: readonly PermissionRoleLike[]): ServerPermission[] => {
  if (rolesIncludeAdmin(roles)) {
    return [...ALL_SERVER_PERMISSIONS];
  }

  const permissions = new Set<ServerPermission>();
  for (const role of roles) {
    for (const permission of resolveRolePermissions(role)) {
      permissions.add(permission);
    }
  }

  return SERVER_PERMISSION_KEYS.filter((permission) => permissions.has(permission));
};

export const userHasPermission = (
  roles: readonly PermissionRoleLike[],
  permission: ServerPermission
): boolean => {
  return resolveUserPermissions(roles).includes(permission);
};

export type OverrideTarget = 'category' | 'channel';
export type OverrideSubject = 'role' | 'member';

/** Changes what a role or one member may do in a category or channel. */
export type PermissionOverride = {
  target_type: OverrideTarget;
  target_id: string;
  subject_type: OverrideSubject;
  subject_id: string;
  allow: ServerPermission[];
  deny: ServerPermission[];
};

export type ChannelPermissionInput = {
  userId: string;
  roles: readonly (PermissionRoleLike & { id: string })[];
  channel: { id: string; category_id: string | null };
  overrides: readonly PermissionOverride[];
};

/** Why a member has a permission in a channel or not: the last step that decided it. */
export type PermissionReason =
  | { granted: boolean; by: 'admin' | 'hidden' | 'timeout' | 'rules' }
  | { granted: boolean; by: 'roles'; roleIds: string[] }
  | { granted: boolean; by: 'override'; target_type: OverrideTarget; subject_type: OverrideSubject; subjectIds: string[] };

/**
 * The rules, weakest first: the roles together, then the category, then the channel. Within each of the two,
 * the role of all members, then the other roles (one that allows wins), then the member themselves.
 * Admins may do everything. Who cannot see a channel can do nothing in it.
 */
export const explainChannelPermissions = (input: ChannelPermissionInput): Map<ServerPermission, PermissionReason> => {
  const result = new Map<ServerPermission, PermissionReason>();
  if (rolesIncludeAdmin(input.roles)) {
    for (const key of SERVER_PERMISSION_KEYS) result.set(key, { granted: true, by: 'admin' });
    return result;
  }

  for (const key of SERVER_PERMISSION_KEYS) result.set(key, { granted: false, by: 'roles', roleIds: [] });
  for (const role of input.roles) {
    for (const key of resolveRolePermissions(role)) {
      const reason = result.get(key);
      if (reason?.by === 'roles') { reason.granted = true; reason.roleIds.push(role.id); }
    }
  }

  const everyone = new Set(input.roles.filter((role) => isAllUsersRoleKey(role.key)).map((role) => role.id));
  const others = new Set(input.roles.filter((role) => !isAllUsersRoleKey(role.key)).map((role) => role.id));
  const targets: [OverrideTarget, string | null][] = [['category', input.channel.category_id], ['channel', input.channel.id]];
  for (const [target_type, targetId] of targets) {
    if (!targetId) continue;
    const here = input.overrides.filter((entry) => entry.target_type === target_type && entry.target_id === targetId);
    const steps: [OverrideSubject, Set<string>][] = [['role', everyone], ['role', others], ['member', new Set([input.userId])]];
    for (const [subject_type, ids] of steps) {
      const matching = here.filter((entry) => entry.subject_type === subject_type && ids.has(entry.subject_id));
      for (const key of CHANNEL_PERMISSION_KEYS) {
        const allowing = matching.filter((entry) => entry.allow.includes(key));
        const deciding = allowing.length ? allowing : matching.filter((entry) => entry.deny.includes(key));
        if (deciding.length) result.set(key, {
          granted: allowing.length > 0, by: 'override', target_type, subject_type, subjectIds: deciding.map((entry) => entry.subject_id)
        });
      }
    }
  }

  if (!result.get('view_channel')!.granted) {
    for (const key of CHANNEL_PERMISSION_KEYS) {
      if (key !== 'view_channel' && result.get(key)!.granted) result.set(key, { granted: false, by: 'hidden' });
    }
  }
  return result;
};

export const resolveChannelPermissions = (input: ChannelPermissionInput): Set<ServerPermission> => {
  const granted = new Set<ServerPermission>();
  for (const [key, reason] of explainChannelPermissions(input)) if (reason.granted) granted.add(key);
  return granted;
};

/** All that members in timeout can still do. Admins are never in timeout. */
export const TIMEOUT_PERMISSIONS: ServerPermission[] = ['view_channel', 'read_message_history'];

/** The roles of a member in timeout: they keep their rank, but not their rights. */
export const limitRolesToTimeout = <T extends PermissionRoleLike>(roles: readonly T[]): T[] =>
  roles.map((role) => ({ ...role, permissions: [...TIMEOUT_PERMISSIONS] }));

export const getRolePosition = (role: PermissionRoleLike): number => {
  if (isAdminRoleKey(role.key)) {
    return Number.MAX_SAFE_INTEGER;
  }
  if (isAllUsersRoleKey(role.key)) {
    return 0;
  }

  const position = Number(role.position);
  return Number.isFinite(position) ? position : 0;
};

export const getHighestRolePosition = (roles: readonly PermissionRoleLike[]): number => {
  return roles.reduce((highest, role) => Math.max(highest, getRolePosition(role)), 0);
};

export const getHighestRole = <T extends PermissionRoleLike>(roles: readonly T[]): T | undefined => {
  return [...roles].sort((left, right) => getRolePosition(right) - getRolePosition(left))[0];
};

export const isRoleLowerThanHighest = (
  actingRoles: readonly PermissionRoleLike[],
  targetRole: PermissionRoleLike
): boolean => {
  return getRolePosition(targetRole) < getHighestRolePosition(actingRoles);
};

export const canManageRole = (
  actingRoles: readonly PermissionRoleLike[],
  targetRole: PermissionRoleLike
): boolean => {
  return userHasPermission(actingRoles, 'manage_roles') && isRoleLowerThanHighest(actingRoles, targetRole);
};

export const canManageMemberWithRoles = (
  actingRoles: readonly PermissionRoleLike[],
  targetRoles: readonly PermissionRoleLike[]
): boolean => {
  return userHasPermission(actingRoles, 'manage_roles')
    && getHighestRolePosition(targetRoles) < getHighestRolePosition(actingRoles);
};

export const canGrantPermissions = (
  actingRoles: readonly PermissionRoleLike[],
  permissions: readonly string[] | string | null | undefined
): boolean => {
  if (rolesIncludeAdmin(actingRoles)) {
    return true;
  }

  const actingPermissions = new Set(resolveUserPermissions(actingRoles));
  return parseServerPermissions(permissions).every((permission) => actingPermissions.has(permission));
};

export const canGrantRole = (
  actingRoles: readonly PermissionRoleLike[],
  role: PermissionRoleLike
): boolean => {
  return isRoleLowerThanHighest(actingRoles, role) && canGrantPermissions(actingRoles, role.permissions);
};

export const canGrantRoles = (
  actingRoles: readonly PermissionRoleLike[],
  roles: readonly PermissionRoleLike[]
): boolean => {
  return roles.every((role) => canGrantRole(actingRoles, role));
};
