import type { Channel, ServerRole } from '../stores/chat'
import {
  CHANNEL_PERMISSION_KEYS,
  explainChannelPermissions,
  isAllUsersRoleKey,
  SERVER_PERMISSION_CATEGORY_LABELS,
  SERVER_PERMISSION_METADATA,
  type OverrideSubject,
  type OverrideTarget,
  type PermissionOverride,
  type PermissionReason,
  type ServerPermission,
  type ServerPermissionMetadata
} from './serverPermissions'

export type PermissionGroup = { category: string; label: string; permissions: ServerPermissionMetadata[] }

/** The permissions by topic, limited to some keys and to what somebody searches for. */
export const groupPermissions = (search = '', keys?: readonly ServerPermission[]): PermissionGroup[] => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = SERVER_PERMISSION_METADATA.filter((entry) => {
    const text = `${entry.label} ${entry.description}`.toLowerCase()
    return (!keys || keys.includes(entry.key)) && words.every((word) => text.includes(word))
  })
  return Object.entries(SERVER_PERMISSION_CATEGORY_LABELS)
    .map(([category, label]) => ({ category, label, permissions: matches.filter((entry) => entry.category === category) }))
    .filter((group) => group.permissions.length > 0)
}

const EVERYWHERE: ServerPermission[] = ['view_channel', 'manage_channels']
const MESSAGES: ServerPermission[] = ['read_message_history', 'attach_files', 'embed_links', 'add_reactions', 'mention_everyone', 'manage_messages', 'bypass_slowmode']
const THREADS: ServerPermission[] = ['create_threads', 'send_messages_in_threads', 'manage_threads']
const VOICE = SERVER_PERMISSION_METADATA.filter(({ category, channel }) => category === 'voice' && channel).map(({ key }) => key)
const BY_TYPE: Record<Channel['type'], ServerPermission[]> = {
  text: [...EVERYWHERE, 'send_messages', 'create_polls', ...MESSAGES, ...THREADS, 'manage_webhooks'],
  forum: [...EVERYWHERE, 'create_polls', ...MESSAGES, ...THREADS],
  // Threads have those of their channel.
  thread: [],
  rss: [...EVERYWHERE, 'send_rss_messages', ...MESSAGES],
  folder: [...EVERYWHERE, 'manage_folder_files'],
  voice: [...EVERYWHERE, ...VOICE],
  drive: [...EVERYWHERE, ...VOICE.filter((key) => key !== 'share_screen')]
}

/** The permissions that mean something in a channel of this type. A category can hold all types. */
export const relevantPermissions = (type?: Channel['type']): ServerPermission[] =>
  type ? CHANNEL_PERMISSION_KEYS.filter((key) => BY_TYPE[type].includes(key)) : [...CHANNEL_PERMISSION_KEYS]

export type Rules = { allow: ServerPermission[]; deny: ServerPermission[] }
export type RuleState = 'allow' | 'inherit' | 'deny'

export const NO_RULES: Rules = { allow: [], deny: [] }
export const ruleState = (rules: Rules, key: ServerPermission): RuleState =>
  rules.allow.includes(key) ? 'allow' : rules.deny.includes(key) ? 'deny' : 'inherit'

export const withRule = (rules: Rules, key: ServerPermission, state: RuleState): Rules => {
  const next = (list: ServerPermission[], include: boolean) => CHANNEL_PERMISSION_KEYS.filter((entry) => entry === key ? include : list.includes(entry))
  return { allow: next(rules.allow, state === 'allow'), deny: next(rules.deny, state === 'deny') }
}

export const sameRules = (a: Rules, b: Rules) => CHANNEL_PERMISSION_KEYS.every((key) => ruleState(a, key) === ruleState(b, key))

export type RuleSubject = { type: OverrideSubject; id: string }
export type RuleTarget = { type: OverrideTarget; id: string; categoryId: string | null }

/**
 * What applies to a role or member while they have no rule of their own in this place, and why. A role is looked at as
 * if a member had only that one.
 */
export const explainInherited = (input: {
  subject: RuleSubject
  target: RuleTarget
  /** All roles for a role, and the roles of the member for a member. */
  roles: readonly ServerRole[]
  /** Those of this place and of the category around it. */
  overrides: readonly PermissionOverride[]
}): Map<ServerPermission, PermissionReason> => {
  const { subject, target, overrides } = input
  const isOwn = (entry: PermissionOverride) => entry.target_type === target.type && entry.target_id === target.id
    && entry.subject_type === subject.type && entry.subject_id === subject.id
  return explainChannelPermissions({
    userId: subject.type === 'member' ? subject.id : '',
    roles: subject.type === 'member' ? input.roles : input.roles.filter((role) => role.id === subject.id || isAllUsersRoleKey(role.key)),
    channel: target.type === 'channel' ? { id: target.id, category_id: target.categoryId } : { id: '', category_id: target.id },
    overrides: overrides.filter((entry) => !isOwn(entry))
  })
}

export type ReasonNames = {
  role: (id: string) => string
  /** The category and the channel the explanation is about. */
  category: string
  channel: string
}

const listNames = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/** Why something is allowed or not, in one sentence. */
export const describeReason = (reason: PermissionReason, names: ReasonNames): string => {
  const roles = (ids: string[]) => `the ${ids.length > 1 ? 'roles' : 'role'} ${listNames(ids.map(names.role))}`
  if (reason.by === 'override') {
    const who = reason.subject_type === 'member' ? 'this member' : roles(reason.subjectIds)
    const where = reason.target_type === 'category' ? `category ${names.category}` : `channel ${names.channel}`
    return `${reason.granted ? 'Allowed' : 'Denied'} for ${who} in the ${where}`
  }
  if (reason.by === 'roles') return reason.granted ? `Allowed by ${roles(reason.roleIds)}` : 'No role allows it'
  if (reason.by === 'timeout') return 'Not possible during a timeout'
  if (reason.by === 'rules') return 'Not possible before accepting the rules of the server'
  return reason.by === 'admin' ? 'Admins can do everything' : 'Not possible, because the channel is hidden'
}
