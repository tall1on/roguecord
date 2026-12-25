export type MessageContentKind = 'file' | 'image' | 'link'

export type MessageSearchFilters = {
  query: string
  authorId: string | null
  channelId: string | null
  has: MessageContentKind[]
  /** Days as date fields write them, both included. */
  since: string
  until: string
}

export const hasSearch = (filters: MessageSearchFilters) =>
  Boolean(filters.query.trim() || filters.authorId || filters.has.length || filters.since || filters.until)

/** When a day starts here, in the format the server wants. */
export const getDayStart = (day: string, daysLater = 0): string | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + daysLater).toISOString() : null
}

export const getSearchPayload = (filters: MessageSearchFilters) => ({
  query: filters.query.trim(),
  author_id: filters.authorId,
  channel_id: filters.channelId,
  has: filters.has,
  after: getDayStart(filters.since),
  before: getDayStart(filters.until, 1)
})

/** What the server looks for in a text: words, of which the beginning is enough, and phrases in quotes. */
export const getSearchTerms = (query: string): string[] =>
  [...query.matchAll(/"([^"]*)"|[^\s"]+/g)].map(([part, phrase]) => (phrase ?? part).trim()).filter((term) => /[\p{L}\p{N}]/u.test(term))

const isWordCharacter = (character: string | undefined) => character !== undefined && /[\p{L}\p{N}]/u.test(character)

/** Lower case without accents, but with as many characters as before, so that positions stay the same. */
const simplify = (text: string) => Array.from(text, (character) => {
  const simple = character.normalize('NFD')[0]!.toLowerCase()
  return simple.length === character.length ? simple : character
}).join('')

/** Where a text matches, as [start, end) positions. */
export const findSearchTerms = (text: string, terms: readonly string[]): [number, number][] => {
  const simple = simplify(text)
  const found: [number, number][] = []
  for (const term of terms.map(simplify)) {
    for (let at = simple.indexOf(term); at >= 0; at = simple.indexOf(term, at + term.length)) {
      if (!isWordCharacter(simple[at - 1])) found.push([at, at + term.length])
    }
  }
  return found
}
