import type { MessageMentions } from '../stores/chat'
import { escapeHtml } from './escapeHtml'
import type { MentionNames } from './mentions'
import { emojiLabel, mentionLabel, readMessageText, type TextNode } from './messageText'
import { formatTimestamp } from './timestamps'

type Context = { names: MentionNames; mentions: MessageMentions | null | undefined }

const COLOR = /^#[0-9a-f]{6}$/i
const TAGS = { bold: 'strong', italic: 'em', underline: 'u', strike: 's' } as const

/** Whether what is shown for a link says where it goes, such as `example.com/page` for `https://example.com/page`. */
const showsTarget = (shown: string, host: string) => {
  const text = shown.trim().toLowerCase().replace(/^https?:\/\//, '')
  return text.startsWith(host) && !/[^/?#:]/.test(text.charAt(host.length))
}

/** As many as a line has, about. More of them are shown like text. */
const MAX_LARGE = 30
const UNICODE_EMOJI = /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[\d#*]\ufe0f?\u20e3)(?:[\ufe0f\u20e3\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}]|\u200d\p{Extended_Pictographic})*/gu

/** Whether a message has only emoji, and not too many of them. Those are shown large. */
const isOnlyEmoji = (nodes: readonly TextNode[], names: MentionNames): boolean => {
  let count = 0
  for (const node of nodes) {
    if (node.type === 'emoji' && names.emojis?.has(node.id)) count++
    else if (node.type !== 'text' || node.text.length > 1000 || node.text.replace(UNICODE_EMOJI, () => { count++; return '' }).trim()) return false
  }
  return count > 0 && count <= MAX_LARGE
}

const plainLabel = (nodes: readonly TextNode[]): string => nodes.map((node) =>
  node.type === 'text' || node.type === 'code' ? node.text : 'children' in node ? plainLabel(node.children) : '').join('')

const renderLink = ({ url, label }: Extract<TextNode, { type: 'link' }>, context: Context): string => {
  // What the browser will really open, with international names in the form that cannot imitate others.
  const { href, host } = new URL(url)
  const target = escapeHtml(href)
  const masked = !showsTarget(label ? plainLabel(label) : url, host)
  const extra = `${label || masked ? ` title="${target}"` : ''}${masked ? ' data-masked' : ''}`
  return `<a href="${target}" target="_blank" rel="noopener noreferrer" class="msg-link"${extra}>${label ? render(label, context) : escapeHtml(url)}</a>`
}

/** A link with a plain text of its own, outside of a message. The address has to be a valid one. */
export const renderLabelledLink = (url: string, label: string): string =>
  renderLink({ type: 'link', url, label: [{ type: 'text', text: label }], preview: false }, { names: { users: new Map(), roles: new Map(), channels: new Map() }, mentions: null })

const renderPill = (label: string, color: string | null | undefined, attributes = ''): string => {
  const style = color && COLOR.test(color) ? ` style="color:${color};background-color:${color}26"` : ''
  return `<span class="msg-mention${style && ' role-color'}"${style}${attributes}>${escapeHtml(label)}</span>`
}
const button = (name: string, id: string) => ` role="button" tabindex="0" data-${name}="${escapeHtml(id)}"`

const renderNode = (node: TextNode, context: Context): string => {
  const { names, mentions } = context
  switch (node.type) {
    case 'text': return escapeHtml(node.text)
    case 'bold': case 'italic': case 'underline': case 'strike':
      return `<${TAGS[node.type]}>${render(node.children, context)}</${TAGS[node.type]}>`
    case 'spoiler':
      return `<span class="msg-spoiler${node.children.some(({ type }) => type === 'codeblock') ? ' is-block' : ''}" role="button" tabindex="0" aria-label="Spoiler, press to show"><span inert aria-hidden="true">${render(node.children, context)}</span></span>`
    case 'code': return `<code class="msg-code">${escapeHtml(node.text)}</code>`
    case 'codeblock': {
      const language = escapeHtml(node.language)
      return `<div class="msg-block"><div class="msg-block-head"><span>${language || 'code'}</span><button type="button" data-copy aria-label="Copy code">Copy</button></div>`
        + `<pre><code${language ? ` data-lang="${language}"` : ''}>${escapeHtml(node.text)}</code></pre></div>`
    }
    case 'link': return renderLink(node, context)
    // The hour format and what is relative to now come later, see `MessageText.vue`.
    case 'time': return `<time class="msg-time" datetime="${new Date(node.at).toISOString()}" data-format="${node.format}">${escapeHtml(formatTimestamp(node.at, node.format))}</time>`
    case 'user': {
      const user = names.users.get(node.id)
      return renderPill(mentionLabel(node, names), user?.color, user && button('user', node.id))
    }
    case 'channel': return renderPill(mentionLabel(node, names), null, names.channels.has(node.id) ? button('channel', node.id) : '')
    // Without the right to mention them, these are only text.
    case 'role': return mentions?.roles.includes(node.id) ? renderPill(mentionLabel(node, names), names.roles.get(node.id)?.color) : escapeHtml(mentionLabel(node, names))
    case 'emoji': {
      const label = escapeHtml(emojiLabel(node, names))
      const emoji = names.emojis?.get(node.id)
      return emoji ? `<img class="msg-emoji" src="${escapeHtml(emoji.url)}" alt="${label}" title="${label}" draggable="false">` : label
    }
    case 'everyone': return mentions?.everyone ? renderPill(`@${node.name}`, null) : `@${node.name}`
    case 'heading': return `<h${node.level + 2} class="msg-h${node.level}">${render(node.children, context)}</h${node.level + 2}>`
    case 'quote': return `<blockquote class="msg-quote">${render(node.children, context)}</blockquote>`
    case 'list': {
      const items = node.items.map((item) => `<li>${render(item, context)}</li>`).join('')
      return node.ordered ? `<ol class="msg-list" start="${node.start}">${items}</ol>` : `<ul class="msg-list">${items}</ul>`
    }
  }
}

const render = (nodes: readonly TextNode[], context: Context): string => {
  let html = ''
  for (const node of nodes) html += renderNode(node, context)
  return html
}

const renderWhole = (nodes: readonly TextNode[], context: Context): string => {
  const html = render(nodes, context)
  return isOnlyEmoji(nodes, context.names) ? `<span class="msg-large">${html}</span>` : html
}

/**
 * The markup of a message as HTML. Everything in it that comes from people went through `escapeHtml`, and every tag and
 * attribute is written here.
 */
export const renderMessageHtml = (content: string, names: MentionNames, mentions?: MessageMentions | null): string =>
  renderWhole(readMessageText(content), { names, mentions })

/** Text that was read before, for places without members and channels to mention. */
export const renderNodes = (nodes: readonly TextNode[]): string =>
  renderWhole(nodes, { names: { users: new Map(), roles: new Map(), channels: new Map() }, mentions: null })
