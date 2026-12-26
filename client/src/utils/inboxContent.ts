import { isId, type CallInvite, type Edited, type MessageRef, type SharedFile } from './inboxTypes'
import { formatFileSize } from './fileSize'

// Leave space for the group roster, escaped caption and nested encrypted
// envelopes inside the relay's 49,152-character packet limit.
export const MAX_IMAGE_URL = 12800
export const MAX_CAPTION = 350
export const MAX_TEXT = 4000
/** What version 0.0.14 and older take. They lose a message without a trace if it has more. */
const OLD_MAX_TEXT = 1500
/** As JSON in UTF-8. Encryption and encoding make about three times of it. */
export const MAX_CONTENT_BYTES = 15_800
const MAX_FILE_NAME = 200

/** The check of version 0.0.14. Everything of the kind `text` has to pass it. */
export function isReadableByAll(text: unknown, image: unknown): text is string {
  if (typeof text !== 'string') return false
  if (image === undefined) return text.length <= OLD_MAX_TEXT && !!text.trim()
  return text.length <= MAX_CAPTION && typeof image === 'string' && image.length <= MAX_IMAGE_URL
    && /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)
}

export type Written = {
  text: string
  image?: string
  reply?: MessageRef
  file?: SharedFile
  call?: CallInvite
  edited?: Edited
}
export type TextContent = {
  kind: 'text'
  members: string[]
  /** What older versions show. */
  text: string
  image?: string
  time: number
  /** The text really is this much of `text`, and `rest`. */
  cut?: number
  rest?: string
  reply?: MessageRef
  file?: SharedFile
  call?: CallInvite
  edited?: Edited
}

export const contentBytes = (content: unknown) => new TextEncoder().encode(JSON.stringify(content)).length

/** Does not leave half an emoji at the end. */
const cutText = (text: string, length: number) => {
  const end = text.length > length && /[\uD800-\uDBFF]/.test(text.charAt(length - 1)) ? length - 1 : length
  return text.slice(0, end)
}

const LONGER = '…\n\n[This message is longer. Update Roguecord to read all of it.]'
const LONGER_CAPTION = '… [Update Roguecord to read more.]'

const fallbackNote = ({ file, call }: Written): string => {
  if (call) return `📞 ${call.video ? 'Video call' : 'Call'}. Update Roguecord to answer calls here.`
  return file ? `📎 ${cutText(file.name, 100)} (${formatFileSize(file.size)}). Update Roguecord to open files.` : ''
}

/** Puts a message into the form that older versions can show too. */
export function packText(written: Written, members: string[], time: number): TextContent {
  const { text, image, reply, file, call, edited } = written
  const content: TextContent = { kind: 'text', members, text, image, time, reply, file, call, edited }
  // A picture with its caption already says enough without the file.
  const note = image && !call ? '' : fallbackNote(written)
  const limit = image ? MAX_CAPTION : OLD_MAX_TEXT
  const joined = note && text ? `${text}\n\n${note}` : note || text
  if (joined.length <= limit) {
    if (note) Object.assign(content, { text: joined, cut: text.length })
    return content
  }
  const end = note ? `…\n\n${note}` : image ? LONGER_CAPTION : LONGER
  const head = cutText(text, limit - end.length)
  Object.assign(content, { text: head + end, cut: head.length, rest: text.slice(head.length) })
  return content
}

export type Problem = '' | 'empty' | 'long'
/** Why a message cannot be sent like this. */
export function findProblem(written: Written, members: string[]): Problem {
  if (!written.text.trim() && !written.image && !written.file && !written.call) return 'empty'
  if (written.text.length > MAX_TEXT) return 'long'
  return contentBytes(packText(written, members, Date.now())) > MAX_CONTENT_BYTES ? 'long' : ''
}

const isCount = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max
/** More than any server takes. It has to fit into memory. */
const MAX_FILE_SIZE = 1024 ** 3
export const MAX_REVISION = 1e9
export const readVersion = (value: any) => isCount(value?.rev, MAX_REVISION) && isId(value.id) ? { rev: value.rev as number, id: value.id as string } : undefined
/** The clock of the sender may be wrong, but nothing was sent in the future. */
export const readTime = (time: unknown) => isCount(time) && time > 0 ? Math.min(time, Date.now()) : Date.now()

/** A name that cannot point to a folder or hide its ending. */
export function cleanFileName(name: string): string {
  const cleaned = name.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, '').replace(/[\\/:*?"<>|]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '')
  if (cleaned.length <= MAX_FILE_NAME) return cleaned || 'file'
  const ending = /\.[^.]{1,15}$/.exec(cleaned)?.[0] ?? ''
  return cutText(cleaned, MAX_FILE_NAME - ending.length) + ending
}

const isKey = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value)
const isServer = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 100

export function readRef(value: any): MessageRef | undefined {
  return isId(value?.sender) && isId(value.id) ? { sender: value.sender, id: value.id } : undefined
}

export function readFile(value: any): SharedFile | undefined {
  if (!value || typeof value.name !== 'string' || !isCount(value.size, MAX_FILE_SIZE) || value.size === 0 || !isKey(value.key) || !isId(value.hash) || !isCount(value.expires)
    || !Array.isArray(value.places) || !value.places.length || value.places.length > 5
    || !value.places.every((place: any) => isServer(place?.server) && isId(place.name))) return undefined
  const { size, key, hash, expires, width, height } = value
  const hasSides = isCount(width, 100_000) && isCount(height, 100_000) && width > 0 && height > 0
  return {
    name: cleanFileName(value.name), size, key, hash, expires,
    places: value.places.map(({ server, name }: SharedFile['places'][number]) => ({ server, name })),
    ...(hasSides ? { width, height } : {})
  }
}

export function readInvite(value: any): CallInvite | undefined {
  return isId(value?.room) && isServer(value.server) && isKey(value.secret)
    ? { room: value.room, server: value.server, secret: value.secret, video: value.video === true } : undefined
}

/** What somebody wrote. What does not make sense is left out, so that at least the text for older versions stays. */
export function unpackText(content: any): Written | null {
  if (!isReadableByAll(content?.text, content?.image)) return null
  const { text, image, cut, rest } = content
  const file = readFile(content.file)
  const call = file ? undefined : readInvite(content.call)
  const version = readVersion(content.edited)
  const written: Written = {
    text, image, file, call, reply: readRef(content.reply),
    edited: version && { ...version, time: readTime(content.edited.time) }
  }
  if (isCount(cut, text.length) && (rest === undefined || typeof rest === 'string')) {
    const full = text.slice(0, cut) + (rest ?? '')
    if (full.length <= MAX_TEXT && (full.trim() || image || file || call)) written.text = full
  }
  return written
}
