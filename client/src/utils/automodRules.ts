import type { AutomodKind, AutomodRule, SpamConfig } from '../../../server/src/automod/rules'
import type { RaidSettings } from './communitySettings'
import { formatSpan } from './dateText'

// The server's own types and limits.
export * from '../../../server/src/automod/rules'

/** What the server says to those who manage AutoMod. */
export type AutomodSettings = { rules: AutomodRule[]; raid: RaidSettings; public_channel_ids: string[]; can_time_out: boolean; saved_id?: string }

export type AutomodHit = {
  rule_id: string; name: string; reason: string
  /** The word or address. */
  found: string | null
  block: boolean; alert: boolean; timeout_seconds: number | null
}

export const KIND_LABELS: Record<AutomodKind, string> = { words: 'Words', spam: 'Spam', links: 'Links' }

/** One entry per line, without empty lines and doubles. */
export const readLines = (text: string): string[] => [...new Set(text.split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean))]

/** What happens, in a few words. */
export const describeActions = (rule: { block: boolean; alert: boolean; timeout_seconds: number | null }): string =>
  [rule.block && 'blocks', rule.alert && 'alerts', rule.timeout_seconds !== null && `times out for ${formatSpan(rule.timeout_seconds)}`].filter(Boolean).join(', ')

const count = (entries: unknown[], name: string) => `${entries.length} ${name}${entries.length === 1 ? '' : 's'}`
const SPAM_LABELS: Record<keyof SpamConfig, string> = {
  flood: 'many messages', repeats: 'repeated text', mentions: 'mentions', emoji: 'emoji', lines: 'lines', capitals: 'capital letters'
}

/** What a rule looks for, for the list. */
export const describeRule = (rule: AutomodRule): string => {
  if (rule.kind === 'words') return count(rule.config.words, 'word')
  if (rule.kind === 'links') return rule.config.only === 'invites' ? 'Invites' : rule.config.allowed_hosts.length ? `All links but ${rule.config.allowed_hosts.length}` : 'All links'
  const checks = (Object.keys(SPAM_LABELS) as (keyof SpamConfig)[]).filter((key) => rule.config[key] !== null).map((key) => SPAM_LABELS[key]).join(', ')
  return checks.charAt(0).toUpperCase() + checks.slice(1)
}

/**
 * The text of the field after the server refused a message. What was typed since stays, and several refused messages
 * keep their order. `kept` is what earlier refusals put there.
 */
export const putBack = (current: string, kept: string, refused: string): { text: string; kept: string } => {
  const before = kept && current.startsWith(kept) ? kept : ''
  const typed = current.slice(before.length).replace(/^\n/, '')
  const restored = before ? `${before}\n${refused}` : refused
  return { text: typed.trim() ? `${restored}\n${typed}` : restored, kept: restored }
}
