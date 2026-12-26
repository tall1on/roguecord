// A file is encrypted in pieces with a key that is made for it and used only once. Each piece knows its place and whether it
// is the last, so that a server can neither reorder nor shorten a file. The hash binds the message to these exact bytes.

const PIECE = 256 * 1024
const TAG = 16
const utf8 = new TextEncoder()

export const encryptedSize = (size: number) => size + Math.max(1, Math.ceil(size / PIECE)) * TAG

const parameters = (index: number, isLast: boolean) => {
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setUint32(8, index)
  return { name: 'AES-GCM', iv, additionalData: utf8.encode(`roguecord:file:v1:${index}:${isLast ? 'last' : 'more'}`) }
}
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const hashOf = async (data: BufferSource) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (byte) => byte.toString(16).padStart(2, '0')).join('')

export async function encryptFile(file: Blob): Promise<{ data: Uint8Array<ArrayBuffer>; key: string; hash: string }> {
  const secret = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt'])
  const data = new Uint8Array(encryptedSize(file.size))
  let written = 0
  for (let index = 0; index === 0 || index * PIECE < file.size; index++) {
    const plain = await file.slice(index * PIECE, (index + 1) * PIECE).arrayBuffer()
    const sealed = new Uint8Array(await crypto.subtle.encrypt(parameters(index, (index + 1) * PIECE >= file.size), key, plain))
    data.set(sealed, written)
    written += sealed.length
  }
  if (written !== data.length) throw new Error('The file changed while it was read.')
  return { data, key: toBase64(secret), hash: await hashOf(data) }
}

export async function decryptFile(data: Uint8Array<ArrayBuffer>, { key: secret, hash, size }: { key: string; hash: string; size: number }): Promise<Uint8Array<ArrayBuffer>> {
  if (data.length !== encryptedSize(size) || await hashOf(data) !== hash) throw new Error('This is not the file that was sent.')
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(secret), (char) => char.charCodeAt(0)), 'AES-GCM', false, ['decrypt'])
  const plain = new Uint8Array(size)
  for (let index = 0; index === 0 || index * PIECE < size; index++) {
    const from = index * (PIECE + TAG)
    const piece = data.subarray(from, from + PIECE + TAG)
    plain.set(new Uint8Array(await crypto.subtle.decrypt(parameters(index, (index + 1) * PIECE >= size), key, piece)), index * PIECE)
  }
  return plain
}

export type MediaKind = 'image' | 'video' | 'audio'
/** For everything that is only offered for download. */
export const PLAIN_TYPE = 'application/octet-stream'

const text = (bytes: Uint8Array, from: number, length: number) => String.fromCharCode(...bytes.subarray(from, from + length))

/**
 * The type a browser gets to see. It is read from the file, because the sender can claim anything, and only pictures, videos
 * and sounds have one. Pages, SVG and PDF files could run something with the rights of this app.
 */
export function detectMedia(bytes: Uint8Array): { type: string; kind: MediaKind | null } {
  const start = text(bytes, 0, 12)
  const image = (type: string) => ({ type, kind: 'image' as const })
  const video = (type: string) => ({ type, kind: 'video' as const })
  const audio = (type: string) => ({ type, kind: 'audio' as const })
  if (start.startsWith('\x89PNG\r\n\x1a\n')) return image('image/png')
  if (start.startsWith('\xff\xd8\xff')) return image('image/jpeg')
  if (start.startsWith('GIF87a') || start.startsWith('GIF89a')) return image('image/gif')
  if (start.startsWith('RIFF')) {
    if (start.endsWith('WEBP')) return image('image/webp')
    if (start.endsWith('WAVE')) return audio('audio/wav')
  }
  if (start.slice(4, 8) === 'ftyp') {
    const brand = start.slice(8)
    if (brand === 'avif' || brand === 'avis') return image('image/avif')
    if (brand === 'M4A ' || brand === 'M4B ') return audio('audio/mp4')
    return ['heic', 'heix', 'mif1', 'msf1', 'crx '].includes(brand) ? { type: PLAIN_TYPE, kind: null } : video('video/mp4')
  }
  if (start.startsWith('\x1a\x45\xdf\xa3')) return video('video/webm')
  if (start.startsWith('OggS')) return /OpusHead|vorbis|FLAC/.test(text(bytes, 0, 64)) ? audio('audio/ogg') : video('video/ogg')
  if (start.startsWith('fLaC')) return audio('audio/flac')
  if (start.startsWith('ID3') || (bytes[0] === 0xff && [0xfb, 0xf3, 0xf2, 0xfa].includes(bytes[1]!))) return audio('audio/mpeg')
  return { type: PLAIN_TYPE, kind: null }
}
