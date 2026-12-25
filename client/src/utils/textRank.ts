const SEPARATOR = /[\s_.\-()[\]|]/

/** How well a lower case text fits what somebody types: 0 is best, and -1 does not fit. */
export const rankText = (text: string, query: string): number => {
  if (!query || text === query) return 0
  const at = text.indexOf(query)
  if (at === 0) return 1
  if (at < 0) return -1
  for (let index = at; index >= 0; index = text.indexOf(query, index + 1)) if (SEPARATOR.test(text[index - 1]!)) return 2
  return 3
}
