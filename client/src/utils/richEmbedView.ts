import type { MessageAttachment, RichEmbed } from '../stores/chat'
import { escapeHtml } from './escapeHtml'
import type { MentionNames } from './mentions'
import { renderLabelledLink, renderMessageHtml } from './messageHtml'

/** A card ready to be shown. What ends with `Html` went through the functions of `messageHtml.ts`. */
export type RichEmbedView = {
  color: string | null
  authorHtml: string | null
  authorIcon: string | null
  titleHtml: string | null
  descriptionHtml: string | null
  fields: { nameHtml: string; valueHtml: string; inline: boolean }[]
  image: string | null
  thumbnail: string | null
  footer: string | null
  footerIcon: string | null
  time: string | null
}

/** A plain copy that can be sent to a worker. */
export const copyRichEmbeds = (embeds: readonly RichEmbed[] | null | undefined): RichEmbed[] => (embeds ?? []).map((embed) => ({
  ...embed,
  author: embed.author && { ...embed.author },
  footer: embed.footer && { ...embed.footer },
  fields: embed.fields?.map((field) => ({ ...field }))
}))

const ATTACHMENT = 'attachment://'
const findAttachment = (address: string | undefined, attachments: readonly MessageAttachment[]) =>
  address?.startsWith(ATTACHMENT) ? attachments.find(({ original_name }) => original_name === address.slice(ATTACHMENT.length)) : undefined

/** The files that are shown as part of a card, so they need no place of their own. */
export const attachmentsInEmbeds = (embeds: readonly RichEmbed[], attachments: readonly MessageAttachment[]): Set<string> =>
  new Set(embeds.flatMap(({ author, footer, image, thumbnail }) => [author?.icon, footer?.icon, image, thumbnail])
    .flatMap((address) => findAttachment(address, attachments)?.id ?? []))

export const createRichEmbedView = (
  embed: RichEmbed, names: MentionNames, attachments: readonly MessageAttachment[], formatMoment: (time: string) => string
): RichEmbedView => {
  const picture = (address: string | undefined) =>
    (address?.startsWith(ATTACHMENT) ? findAttachment(address, attachments)?.url : address) ?? null
  const heading = (text: string | undefined, url: string | undefined) => text ? url ? renderLabelledLink(url, text) : escapeHtml(text) : null
  const isTime = embed.timestamp && Number.isFinite(Date.parse(embed.timestamp))
  return {
    color: embed.color === undefined ? null : `#${embed.color.toString(16).padStart(6, '0').slice(-6)}`,
    authorHtml: heading(embed.author?.name, embed.author?.url),
    authorIcon: picture(embed.author?.icon),
    titleHtml: heading(embed.title, embed.url),
    descriptionHtml: embed.description ? renderMessageHtml(embed.description, names) : null,
    fields: (embed.fields ?? []).map(({ name, value, inline }) =>
      ({ nameHtml: renderMessageHtml(name, names), valueHtml: renderMessageHtml(value, names), inline: inline === true })),
    image: picture(embed.image),
    thumbnail: picture(embed.thumbnail),
    footer: embed.footer?.text ?? null,
    footerIcon: picture(embed.footer?.icon),
    time: isTime ? formatMoment(embed.timestamp!) : null
  }
}
