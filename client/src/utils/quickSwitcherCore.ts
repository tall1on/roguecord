export type SwitcherKind = 'channel' | 'person' | 'server'
export type SwitcherEntry = {
  kind: SwitcherKind
  /** Channel id, fingerprint or address. */
  id: string
  name: string
  /** The category, or where the name comes from. */
  detail: string
  /** Comes first while nothing was typed. */
  unread?: boolean
}

const PREFIXES: Record<string, SwitcherKind> = { '#': 'channel', '@': 'person', '*': 'server' }
const MAX_RESULTS = 50

const fold = (text: string) => text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase()

/** Lower is better, null is no match: the start of the name, the start of a word, inside, or the letters in this order. */
const score = (name: string, term: string): number | null => {
  const at = name.indexOf(term)
  if (at === 0) return name.length === term.length ? 0 : 1
  if (at > 0) return /[\s\-_.]/.test(name[at - 1]!) ? 2 : 3
  let position = -1
  for (const letter of term) {
    position = name.indexOf(letter, position + 1)
    if (position < 0) return null
  }
  return 4
}

/** The best matches first. `#`, `@` and `*` at the start only look for channels, people and servers. */
export const searchSwitcher = (entries: readonly SwitcherEntry[], input: string): SwitcherEntry[] => {
  const query = input.trimStart()
  const kind = PREFIXES[query[0] ?? '']
  const term = fold((kind ? query.slice(1) : query).trim())
  return entries
    .flatMap((entry, index) => {
      if (kind && entry.kind !== kind) return []
      const rank = term ? score(fold(entry.name), term) : entry.unread ? 0 : 1
      return rank === null ? [] : [{ entry, rank, index }]
    })
    .sort((a, b) => a.rank - b.rank || Number(!!b.entry.unread) - Number(!!a.entry.unread) || (term ? a.entry.name.length - b.entry.name.length : 0) || a.index - b.index)
    .slice(0, MAX_RESULTS)
    .map(({ entry }) => entry)
}
