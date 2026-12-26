import { formatMoment } from './dateText'

export type AuditEntryView = {
  action: string
  target_type: string | null
  target_id: string | null
  target_name: string | null
  details: Record<string, unknown>
}

/** Turns an id into the name it has now, or returns null. */
export type NameLookup = (id: string) => string | null

const SENTENCES: Record<string, string> = {
  'member.kick': 'kicked {target}',
  'member.ban': 'banned {target}',
  'member.unban': 'lifted the ban of {target}',
  'member.timeout': 'timed out {target}',
  'member.timeout_remove': 'ended the timeout of {target}',
  'member.nickname': 'changed the nickname of {target}',
  'complaint.resolve': 'resolved a complaint about {target}',
  'complaint.dismiss': 'dismissed a complaint about {target}',
  'member.roles': 'changed the roles of {target}',
  'channel.permissions': 'changed the permissions of {target}',
  'category.permissions': 'changed the permissions of the category {target}',
  'channel.reorder': 'reordered channels',
  'category.reorder': 'reordered the categories',
  'role.reorder': 'reordered the roles',
  'message.delete': 'deleted a message of {target}',
  'message.bulk_delete': 'deleted several messages in {target}',
  'message.pin': 'pinned a message',
  'message.unpin': 'unpinned a message',
  'voice.move': 'moved {target} to another voice channel',
  'voice.mute': 'muted {target} for everybody',
  'voice.unmute': 'unmuted {target}',
  'voice.deafen': 'deafened {target} for everybody',
  'voice.undeafen': 'undeafened {target}',
  'voice.disconnect': 'disconnected {target} from voice',
  'poll.end': 'ended a poll of {target}',
  'event.start': 'started the event {target}',
  'event.end': 'ended the event {target}',
  'event.skip': 'left out the next time of the event {target}',
  'event.cancel': 'cancelled the event {target}',
  'server.update': 'changed the server settings',
  'server.storage': 'changed the storage settings',
  'server.join_settings': 'changed who can join',
  'automod.create': 'created the AutoMod rule {target}',
  'automod.update': 'changed the AutoMod rule {target}',
  'automod.delete': 'deleted the AutoMod rule {target}',
  'raid.update': 'changed the raid protection',
  'raid.alert': 'noticed many new members',
  'raid.pause': 'paused joining',
  'raid.resume': 'allowed joining again',
  'community.rules': 'changed the rules for new members',
  'community.ask_again': 'asked everybody to accept the rules again',
  'community.questions': 'changed the questions for new members',
  'community.welcome': 'changed the welcome of new members',
  'server.inbox_settings': 'changed the settings for private messages',
  'server.tag': 'changed the tag of the server',
  'server.assistants': 'changed what AI assistants can do',
  'invite.create': 'created an invite',
  'invite.revoke': 'revoked an invite',
  'invite.use': 'joined with an invite',
  'key.create': 'created a privilege key',
  'key.revoke': 'revoked a privilege key',
  'key.use': 'used a privilege key',
  'webhook.create': 'created the webhook {target}',
  'webhook.update': 'changed the webhook {target}',
  'webhook.token': 'made a new address for the webhook {target}',
  'webhook.delete': 'deleted the webhook {target}',
  'bot.create': 'created the bot {target}',
  'bot.update': 'changed the bot {target}',
  'bot.token': 'made a new token for the bot {target}',
  'bot.delete': 'deleted the bot {target}'
}

const NOUNS: Record<string, string> = {
  channel: 'channel', category: 'category', role: 'role', override: 'channel permissions', message: 'message', thread: 'thread', voice: 'voice', invite: 'invite',
  emoji: 'emoji', sticker: 'sticker', sound: 'sound', key: 'privilege key', member: 'member', server: 'server', complaint: 'complaint', event: 'event', poll: 'poll',
  automod: 'AutoMod', raid: 'raid protection', community: 'new members', webhook: 'webhook', bot: 'bot'
}
const VERBS: Record<string, string> = { create: 'created', update: 'changed', delete: 'deleted', reorder: 'reordered', use: 'used' }

const words = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').trim().toLowerCase()
const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)
const split = (action: string): [string, string] => {
  const dot = action.indexOf('.')
  return dot < 0 ? [action, ''] : [action.slice(0, dot), action.slice(dot + 1)]
}

const nameTarget = (entry: AuditEntryView, lookup: NameLookup): string => {
  const name = entry.target_name || (entry.target_id && lookup(entry.target_id)) || ''
  if (!name) return ''
  return entry.target_type === 'channel' ? `#${name.replace(/^#/, '')}` : name
}

/** What somebody did, to be read after their name. Actions that this version does not know are described by their parts. */
export const describeAuditAction = (entry: AuditEntryView, lookup: NameLookup = () => null): string => {
  const target = nameTarget(entry, lookup)
  const sentence = Object.hasOwn(SENTENCES, entry.action) ? SENTENCES[entry.action]! : null
  if (sentence) {
    // A message is no name for whoever wrote it.
    const missing = entry.action === 'message.delete' ? 'a member' : entry.target_type === 'channel' ? 'a channel' : 'a former member'
    return sentence.replace('{target}', () => target || missing)
  }
  const [subject, verb] = split(entry.action)
  if (Object.hasOwn(NOUNS, subject) && Object.hasOwn(VERBS, verb)) return `${VERBS[verb]} the ${NOUNS[subject]}${target ? ` ${target}` : ''}`
  return `did “${words(entry.action)}”${target ? ` on ${target}` : ''}`
}

/** For the filter: an action, or with a dot at the end everything of its group. */
export const labelAuditAction = (action: string): string => {
  const [subject, verb] = split(action)
  const noun = Object.hasOwn(NOUNS, subject) ? NOUNS[subject]! : words(subject)
  return capitalize(verb ? `${noun}: ${words(verb)}` : noun)
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

const showValue = (key: string, value: unknown, lookup: NameLookup): string => {
  if (value === null || value === undefined || value === '') return 'none'
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value === 'number') return /(^|_)(until|at)$|At$/.test(key) && value > 1e11 ? formatMoment(value) : String(value)
  if (typeof value === 'string') return lookup(value) ?? value
  if (Array.isArray(value)) return value.length ? value.map((entry) => showValue(key, entry, lookup)).join(', ') : 'none'
  return Object.entries(value).map(([name, entry]) => `${words(name)} ${showValue(name, entry, lookup)}`).join(', ')
}

/** The rest of what is known about an entry, one line per detail. */
export const describeAuditDetails = (details: Record<string, unknown>, lookup: NameLookup = () => null): string[] =>
  Object.entries(details).flatMap(([key, value]) => {
    if (value === null || value === undefined || value === '' || value === false || (Array.isArray(value) && !value.length)) return []
    const label = capitalize(words(key).replace(/ ids?$/, ''))
    if (isRecord(value) && 'from' in value && 'to' in value) return [`${label}: ${showValue(key, value.from, lookup)} → ${showValue(key, value.to, lookup)}`]
    return [value === true ? label : `${label}: ${showValue(key, value, lookup)}`]
  })
