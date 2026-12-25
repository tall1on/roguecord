import { parseMessageText, type TextNode } from '../../../server/src/messageText'
import type { MentionNames } from './mentions'

// The server's own rules, so that both sides always see the same mentions and links.
export * from '../../../server/src/messageText'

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

/** How a mention looks as plain text, such as `@Anna`. */
export const mentionLabel = (node: Extract<TextNode, { id: string }>, names: MentionNames): string => {
  if (node.type === 'channel') return `#${names.channels.get(node.id) ?? 'unknown channel'}`
  if (node.type === 'role') return `@${names.roles.get(node.id)?.name ?? 'deleted-role'}`
  return `@${names.users.get(node.id)?.name ?? 'unknown-user'}`
}

const endLine = (text: string) => text && !text.endsWith('\n') ? `${text}\n` : text

const toPlain = (nodes: readonly TextNode[], names: MentionNames, hideSpoilers: boolean, indent = ''): string => {
  let text = ''
  let afterBlock = false
  for (const node of nodes) {
    const isBlock = node.type === 'heading' || node.type === 'quote' || node.type === 'list' || node.type === 'codeblock'
    if (isBlock || afterBlock) text = endLine(text)
    afterBlock = isBlock
    const inner = (children: readonly TextNode[]) => toPlain(children, names, hideSpoilers, indent)
    switch (node.type) {
      case 'text': case 'code': case 'codeblock': text += node.text; break
      case 'link': text += node.label ? inner(node.label) : node.url; break
      case 'user': case 'role': case 'channel': text += mentionLabel(node, names); break
      case 'everyone': text += `@${node.name}`; break
      case 'spoiler': text += hideSpoilers ? '(spoiler)' : inner(node.children); break
      case 'list':
        text += node.items.map((item, index) =>
          `${indent}${node.ordered ? `${node.start + index}.` : '•'} ${toPlain(item, names, hideSpoilers, `${indent}  `)}`).join('\n')
        break
      default: text += inner(node.children)
    }
  }
  return text
}

/**
 * The text of a message without markup and with names instead of ids. Previews and notifications hide spoilers and
 * need a single line; copied text keeps its lines.
 */
export const toPlainText = (content: string, names: MentionNames, { preview = false } = {}): string => {
  const text = toPlain(readMessageText(content), names, preview).trim()
  return preview ? text.replace(/\s+/g, ' ') : text
}
