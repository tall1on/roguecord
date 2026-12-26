import { parseMessageText, type TextNode } from '../../../server/src/messageText'
import { plainTextOf, type MentionNames } from '../../../server/src/plainText'
import { formatTimestamp } from './timestamps'

// The server's own rules, so that both sides always see the same mentions and links.
export * from '../../../server/src/messageText'
export { emojiLabel, mentionLabel } from '../../../server/src/plainText'

const MAX_CACHED = 400
const cache = new Map<string, TextNode[]>()

/** Like `parseMessageText`, but remembers the latest texts, because a list of messages is built again and again. */
export const readMessageText = (content: string): readonly TextNode[] => {
  let nodes = cache.get(content)
  if (nodes) cache.delete(content)
  else nodes = parseMessageText(content)
  cache.set(content, nodes)
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
  return nodes
}

/** The text of a message without markup and with names instead of ids. */
export const toPlainText = (content: string, names: MentionNames, options?: { preview?: boolean }): string =>
  plainTextOf(readMessageText(content), names, { ...options, timeLabel: formatTimestamp })
