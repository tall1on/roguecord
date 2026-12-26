import { rankText } from './textRank'

/** What is being typed at the cursor and can be completed. `start` is where its sign is. */
export type SuggestionTrigger = { sign: '@' | '#' | ':' | '/'; query: string; start: number }

export type SuggestionCandidate = {
  key: string
  /** Shown in the list, without the sign. */
  name: string
  /** Written into the text. */
  insert: string
  detail?: string
  color?: string | null
  /** Members who are here come first among equals. */
  online?: boolean
  avatarUrl?: string | null
  /** The picture of a custom emoji. */
  imageUrl?: string
  kind: 'user' | 'role' | 'channel' | 'everyone' | 'emoji' | 'command'
  /** Done instead of writing something. What was typed is removed. */
  run?: () => void
}

/** Names can have spaces, so the text up to the sign can be longer than a word. */
const MAX_QUERY = 40
const collator = new Intl.Collator()

const isInCode = (before: string): boolean => {
  const fences = before.split('```')
  if (fences.length % 2 === 0) return true
  const line = fences[fences.length - 1]!
  return (line.slice(line.lastIndexOf('\n') + 1).split('`').length - 1) % 2 === 1
}

export const findSuggestionTrigger = (text: string, cursor: number): SuggestionTrigger | null => {
  const from = Math.max(0, cursor - MAX_QUERY - 1)
  const recent = text.slice(from, cursor)
  for (let at = recent.length - 1; at >= 0; at--) {
    const char = recent[at]!
    if (char === '\n') return null
    if (char !== '@' && char !== '#' && char !== ':') continue
    const query = recent.slice(at + 1)
    const before = text[from + at - 1]
    if (/^\s/.test(query) || (before !== undefined && !/[\s([{"'*_~|>]/.test(before))) return null
    if (char === ':' && !/^[\w+-]{2,}$/.test(query)) return null
    if (isInCode(text.slice(0, from + at))) return null
    return { sign: char, query, start: from + at }
  }
  return null
}

/** The best candidates first: whole names, then beginnings, then beginnings of words, then anything else. */
export const rankSuggestions = (candidates: readonly SuggestionCandidate[], query: string, limit = 8): SuggestionCandidate[] => {
  const wanted = query.toLowerCase()
  return candidates
    .map((candidate) => ({ candidate, name: candidate.name.toLowerCase(), rank: rankText(candidate.name.toLowerCase(), wanted) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank || Number(b.candidate.online ?? true) - Number(a.candidate.online ?? true)
      || collator.compare(a.name, b.name))
    .slice(0, limit)
    .map(({ candidate }) => candidate)
}
