import { rankText } from './textRank'

export type EmojiName = { emoji: string; names: string[]; description: string }

/** Reads assets/emojiNames.txt: the emoji, its names and maybe a description, with tabs between them. */
export const parseEmojiNames = (text: string): EmojiName[] => text.split(/\r?\n/).filter(Boolean).map((line) => {
  const [emoji = '', names = '', description = ''] = line.split('\t')
  return { emoji, names: names.split(' '), description }
})

/** The name that fits is the first one of the result. */
export const findEmojis = (emojis: readonly EmojiName[], query: string, limit: number): EmojiName[] => {
  const wanted = query.toLowerCase()
  const loose = wanted.replace(/_/g, ' ')
  return emojis
    .flatMap((entry) => {
      const [best] = entry.names
        .map((name) => ({ name, rank: rankText(name, wanted) }))
        .filter(({ rank }) => rank >= 0)
        .sort((a, b) => a.rank - b.rank)
      if (best) return [{ entry: { ...entry, names: [best.name, ...entry.names.filter((name) => name !== best.name)] }, rank: best.rank }]
      const rank = rankText(entry.description, loose)
      return rank >= 0 ? [{ entry, rank: rank + 4 }] : []
    })
    .sort((a, b) => a.rank - b.rank || a.entry.names[0]!.length - b.entry.names[0]!.length)
    .slice(0, limit)
    .map(({ entry }) => entry)
}
