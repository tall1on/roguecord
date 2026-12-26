import { customEmojiText } from '../../../server/src/expressions/rules'
import { findMentions, parseMessageText } from '../../../server/src/messageText'

export { mentionsUser } from '../../../server/src/notificationRules'
export type { MentionNames, NamedMention } from '../../../server/src/plainText'

type Mentionable = { id: string; name: string }
type CustomEmoji = Mentionable & { animated: boolean }
export type MentionKind = 'user' | 'role' | 'channel'

const SIGN: Record<MentionKind, string> = { user: '@', role: '@&', channel: '#' }
const TOKEN = /<(?:@[&!]?|#|a?:\w{2,32}:)[\w-]{1,64}>/g
const TOKEN_HERE = new RegExp(TOKEN.source, 'y')
const MARKER = 'mention-marker-'
const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char)

export const mentionToken = (kind: MentionKind, id: string) => `<${SIGN[kind]}${id}>`

/** The same for every way to write the same thing. Texts keep the name that an emoji had. */
const toKey = (token: string) => token.replace('<@!', '<@').replace(/^<a?:\w+:/, '<:')
const toKeys = (text: string) => text.replace(TOKEN, toKey)

/**
 * What can be typed for each member, role, channel and custom emoji, such as `@Anna Smith`, `#general` or `:party:`.
 * Names that more than one of them has get the start of their id: `@Anna#1f3a`.
 */
export type MentionDirectory = {
  /** By lower case label. */
  tokens: Map<string, string>
  /** By token, without the names of emoji. */
  labels: Map<string, string>
  longest: number
}

export const createMentionDirectory = (
  users: readonly Mentionable[], roles: readonly Mentionable[], channels: readonly Mentionable[], emojis: readonly CustomEmoji[] = []
): MentionDirectory => {
  const entries = ([['user', users], ['role', roles], ['channel', channels]] as const).flatMap(([kind, list]) =>
    list.filter(({ name }) => name.trim()).map(({ id, name }) => ({ id, label: `${SIGN[kind][0]}${name.trim()}`, token: mentionToken(kind, id) })))
    .concat(emojis.map((emoji) => ({ id: emoji.id, label: `:${emoji.name}:`, token: customEmojiText(emoji) })))
  const counts = new Map([['@everyone', 1], ['@here', 1]])
  for (const { label } of entries) counts.set(label.toLowerCase(), (counts.get(label.toLowerCase()) ?? 0) + 1)

  const directory: MentionDirectory = { tokens: new Map(), labels: new Map(), longest: 0 }
  for (const { id, label, token } of entries) {
    let unique = label
    if (counts.get(label.toLowerCase())! > 1) {
      let length = 0
      do unique = `${label}#${id.slice(0, length += 4)}`
      while (length < id.length && directory.tokens.has(unique.toLowerCase()))
    }
    if (directory.tokens.has(unique.toLowerCase())) continue
    directory.tokens.set(unique.toLowerCase(), token)
    directory.labels.set(toKey(token), unique)
    directory.longest = Math.max(directory.longest, unique.length)
  }
  return directory
}

type Piece = { start: number; end: number; replacement: string }

/**
 * Replaces pieces of a text, but only those that are not in code, escaped or part of an address. The parser decides
 * that: it reads the text with a mention in each of these places.
 */
const replaceMentions = (text: string, pieces: readonly Piece[]): string => {
  if (!pieces.length) return text
  const build = (replace: (piece: Piece, index: number) => string) => {
    let result = ''
    let end = 0
    pieces.forEach((piece, index) => {
      result += text.slice(end, piece.start) + replace(piece, index)
      end = piece.end
    })
    return result + text.slice(end)
  }
  const real = findMentions(parseMessageText(build((_, index) => `<@${MARKER}${index}>`))).users
  return build((piece, index) => real.has(`${MARKER}${index}`) ? piece.replacement : text.slice(piece.start, piece.end))
}

const findLabels = (text: string, { tokens, longest }: MentionDirectory): Piece[] => {
  const pieces: Piece[] = []
  let wordStart = 0
  for (let start = 0; start < text.length; start++) {
    const char = text[start]!
    if (/\s/.test(char)) wordStart = start + 1
    if (char === '<') {
      TOKEN_HERE.lastIndex = start
      if (TOKEN_HERE.test(text)) start = TOKEN_HERE.lastIndex - 1
      continue
    }
    if (char !== '@' && char !== '#' && char !== ':') continue
    const before = text[start - 1]
    // Emoji can follow anything but the digits of a time.
    if ((char === ':' ? /\d/.test(before ?? '') && /\d/.test(text[start + 1] ?? '') : isWord(before) || before === char) || /https?:\/\//i.test(text.slice(Math.max(wordStart, start - 2048), start))) continue
    for (let end = Math.min(text.length, start + longest); end > start + 1; end--) {
      if (isWord(text[end]) && isWord(text[end - 1])) continue
      const token = tokens.get(text.slice(start, end).toLowerCase())
      if (!token) continue
      pieces.push({ start, end, replacement: token })
      start = end - 1
      break
    }
  }
  return pieces
}

/** Turns the names in a typed text into ids, the way messages are stored. */
export const encodeMentions = (text: string, directory: MentionDirectory): string => replaceMentions(text, findLabels(text, directory))

/** Turns the ids of a stored text into names, for editing it. Sending the result again gives the same text. */
export const decodeMentions = (content: string, directory: MentionDirectory): string => {
  const pieces = [...content.matchAll(TOKEN)].flatMap((match): Piece[] => {
    const label = directory.labels.get(toKey(match[0]))
    return label ? [{ start: match.index, end: match.index + match[0].length, replacement: label }] : []
  })
  const stored = toKeys(encodeMentions(content, directory))
  const isSame = (text: string) => toKeys(encodeMentions(text, directory)) === stored
  const all = replaceMentions(content, pieces)
  if (isSame(all)) return all
  // Some name would be read differently together with what is around it. That mention stays an id.
  const kept: Piece[] = []
  for (const piece of pieces) {
    kept.push(piece)
    if (!isSame(replaceMentions(content, kept))) kept.pop()
  }
  return replaceMentions(content, kept)
}
