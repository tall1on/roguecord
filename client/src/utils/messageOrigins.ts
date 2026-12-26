import type { Message, MessageReplyReference, RichEmbed, User } from '../stores/chat'

/** Marks everybody who is no person. Shown next to the name, wherever the name of an author is. */
export type AuthorBadge = 'BOT' | 'WEBHOOK'

export const getAuthorBadge = (user: { role?: string | null; is_bot?: unknown; is_webhook?: unknown } | null | undefined): AuthorBadge | null => {
  if (user?.is_webhook) return 'WEBHOOK'
  return user?.is_bot || user?.role === 'bot' ? 'BOT' : null
}

/** For places that only have text, such as notifications. */
export const nameWithBadge = (user: Parameters<typeof getAuthorBadge>[0] & { username?: string } | null | undefined, unknown = 'Somebody'): string => {
  const badge = getAuthorBadge(user)
  return `${user?.username || unknown}${badge ? ` [${badge}]` : ''}`
}

type ResolveUrl = (url: string | null | undefined) => string | null
type Webhook = { id: string; name: string; avatar_url: string | null }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined
const webAddress = (value: unknown): string | undefined => {
  try {
    const url = new URL(text(value) ?? '')
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined
  } catch {
    return undefined
  }
}

/** Pictures only come from the server itself, so that nobody else learns who reads a message. */
const readPicture = (value: unknown, resolveUrl: ResolveUrl): string | undefined => {
  const address = text(value)
  if (!address || address.startsWith('attachment://')) return address
  const isOwn = /^\/(?![/\\])/.test(address) || address.startsWith(resolveUrl('/') ?? '/')
  return isOwn ? resolveUrl(address) ?? undefined : undefined
}

/** Takes the cards of a message the way the server sends them. Whatever is not as expected is left out. */
export const readRichEmbeds = (value: unknown, resolveUrl: ResolveUrl): RichEmbed[] => (Array.isArray(value) ? value : []).filter(isRecord).map((embed) => {
  const author = isRecord(embed.author) ? embed.author : {}
  const footer = isRecord(embed.footer) ? embed.footer : {}
  return {
    title: text(embed.title),
    url: webAddress(embed.url),
    description: text(embed.description),
    color: Number.isInteger(embed.color) ? embed.color as number : undefined,
    author: text(author.name) ? { name: author.name as string, url: webAddress(author.url), icon: readPicture(author.icon, resolveUrl) } : undefined,
    fields: (Array.isArray(embed.fields) ? embed.fields : []).filter(isRecord)
      .map((field) => ({ name: text(field.name) ?? '', value: text(field.value) ?? '', inline: field.inline === true })),
    image: readPicture(embed.image, resolveUrl),
    thumbnail: readPicture(embed.thumbnail, resolveUrl),
    footer: text(footer.text) ? { text: footer.text as string, icon: readPicture(footer.icon, resolveUrl) } : undefined,
    timestamp: text(embed.timestamp)
  }
})

const embedText = (embeds: readonly RichEmbed[]): string => embeds
  .flatMap(({ author, title, description, fields, footer }) => [author?.name, title, description, ...(fields ?? []).flatMap(({ name, value }) => [name, value]), footer?.text])
  .filter(Boolean).join('\n')

const showWebhook = (user: User | undefined, webhook: Webhook, resolveUrl: ResolveUrl): User => ({
  ...(user ?? { id: webhook.id, role: 'system', created_at: '' }),
  username: text(webhook.name) ?? 'Webhook',
  avatar_url: readPicture(webhook.avatar_url, resolveUrl) ?? null,
  is_webhook: true
})

/**
 * Puts the name and picture of a webhook where the app looks for those of an author, and the text of cards where it
 * looks for a text to quote.
 */
export const applyMessageOrigin = (message: Message, resolveUrl: ResolveUrl): Message => {
  const { webhook, reply_origin: origin, reply_to_message: reply } = message
  if (!webhook && !origin && !message.rich_embeds) return message
  const embeds = readRichEmbeds(message.rich_embeds, resolveUrl)
  return {
    ...message,
    ...(webhook ? { user: showWebhook(message.user, webhook, resolveUrl) } : {}),
    ...(embeds.length ? { rich_embeds: embeds, embed_text: embedText(embeds) } : { rich_embeds: undefined }),
    ...(origin && reply ? {
      reply_to_message: {
        ...reply,
        ...(origin.webhook ? { user: showWebhook(reply.user, origin.webhook, resolveUrl) }
          : origin.is_bot && reply.user ? { user: { ...reply.user, is_bot: true } } : {}),
        embed_text: text(origin.text)
      } satisfies MessageReplyReference
    } : {})
  }
}
