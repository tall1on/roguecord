import type { CallOutcome, Letter, RelayFeatures } from './inboxTypes'
import { formatFileSize } from './fileSize'

/** Files that reach everybody here, perhaps through several servers. Null if there is no way right now. */
export function fileLimits(relays: readonly RelayFeatures[], others: readonly string[]): { size: number; days: number } | null {
  let size = Infinity
  let days = Infinity
  for (const person of others) {
    const usable = relays.filter((relay) => relay.maxFileSize > 0 && relay.members.includes(person))
    if (!usable.length) return null
    size = Math.min(size, Math.max(...usable.map((relay) => relay.maxFileSize)))
    days = Math.min(days, Math.min(...usable.map((relay) => relay.fileDays)))
  }
  return others.length ? { size, days } : null
}
export const callRelays = (relays: readonly RelayFeatures[], person: string) => relays.filter((relay) => relay.calls && relay.members.includes(person))

export const formatCallTime = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  return parts[0] ? parts.map((part, index) => index ? String(part).padStart(2, '0') : part).join(':') : `${parts[1]}:${String(parts[2]).padStart(2, '0')}`
}

/** What happened with a call, for the person who looks at it. */
export function describeCall({ call }: Pick<Letter, 'call'>, own: boolean): string {
  if (!call) return ''
  const kind = call.video ? 'Video call' : 'Call'
  const outcomes: Record<CallOutcome, string> = {
    ringing: own ? 'Calling…' : `Incoming ${kind.toLowerCase()}`,
    answered: `${kind} in progress`,
    elsewhere: own ? `${kind} from another device of yours` : `${kind}, answered on another device`,
    declined: own ? `${kind} declined` : `You declined a ${kind.toLowerCase()}`,
    busy: own ? `${kind}: the other person was busy` : `Missed ${kind.toLowerCase()} during another call`,
    missed: own ? `${kind}: no answer` : `Missed ${kind.toLowerCase()}`,
    cancelled: `${kind} cancelled`,
    failed: `${kind} could not connect`,
    ended: call.started && call.ended ? `${kind}, ${formatCallTime(call.ended - call.started)}` : `${kind} ended`
  }
  return outcomes[call.outcome]
}

/** One line for lists and quotes. */
export function summarizeLetter(letter: Letter, own: boolean, plain?: string): string {
  if (letter.deleted) return 'Message deleted'
  if (letter.call) return describeCall(letter, own)
  const text = plain ?? letter.text
  if (letter.file) return `📎 ${letter.file.name}${text ? `: ${text}` : ` (${formatFileSize(letter.file.size)})`}`
  return text || 'Image'
}
