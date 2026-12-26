import type { JoinMode } from './accessTypes'
import { getHttpBaseFromWsAddress, isLocalServerHostname, normalizeServerAddress } from './wsMessageCore'

/** What stands next to the name of whoever wears the tag of a server. */
export type TagLook = { text: string; emoji: string | null }
/** Without an address it is the tag of the open server. */
export type WornTag = TagLook & { serverId: string; address: string | null }
/** What a server says about itself to somebody who clicked its tag. */
export type ServerCard = {
  id: string
  name: string
  description: string
  icon: string | null
  tag: TagLook
  members: number
  online: number
  join: JoinMode
  invite: string | null
}

export const TAG_LENGTH = 4
const MAX_EMOJI = 64
const MAX_ANSWER_BYTES = 64 * 1024
const ANSWER_TIME_MS = 10_000

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const readText = (value: unknown, length: number) => typeof value === 'string' ? value.trim().slice(0, length) : ''
const readCount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

/** Other servers send these too, so nothing is taken for granted. */
export const readTagLook = (value: unknown): TagLook | null => {
  if (!isRecord(value)) return null
  const text = [...readText(value.text, 32)].slice(0, TAG_LENGTH).join('')
  return text ? { text, emoji: readText(value.emoji, MAX_EMOJI) || null } : null
}

export const readWornTag = (value: unknown): WornTag | null => {
  const look = readTagLook(value)
  if (!look || !isRecord(value) || typeof value.server_id !== 'string') return null
  const address = typeof value.address === 'string' && /^wss?:\/\//i.test(value.address) ? value.address : null
  return { ...look, serverId: value.server_id, address }
}

const parse = (address: string, base?: string): URL | null => {
  try {
    return new URL(address, base)
  } catch {
    return null
  }
}

/** The same server can be written in more than one way. */
export const isSameAddress = (one: string, other: string): boolean => {
  const url = parse(normalizeServerAddress(one))
  return !!url && url.href === parse(normalizeServerAddress(other))?.href
}

/** For people. A URL writes letters that only look like others in a way that shows the difference. */
export const showAddress = (address: string): string => {
  const url = parse(normalizeServerAddress(address))
  return url ? url.host + url.pathname.replace(/\/$/, '') : address
}

/** Whether only this computer can reach it. */
export const isLocalAddress = (address: string): boolean => isLocalServerHostname(parse(normalizeServerAddress(address))?.hostname ?? '')

export const readServerCard = (value: unknown, base: string): ServerCard | null => {
  if (!isRecord(value)) return null
  const tag = readTagLook(value.tag)
  const name = readText(value.name, 100)
  if (!tag || !name) return null
  const icon = typeof value.icon === 'string' ? parse(value.icon, base) : null
  return {
    id: readText(value.id, 100), name, description: readText(value.description, 300), tag,
    // A picture from anywhere else would tell a third party who looks at this.
    icon: icon && icon.origin === parse(base)?.origin ? icon.href : null,
    members: readCount(value.members), online: readCount(value.online),
    join: value.join === 'password' || value.join === 'invite' ? value.join : 'open',
    invite: typeof value.invite === 'string' && /^[A-Z0-9]{4,64}$/i.test(value.invite) ? value.invite : null
  }
}

/** A stranger answers, who could go on forever. */
async function readAnswer(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_ANSWER_BYTES) {
      void reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
  try {
    return JSON.parse(text + decoder.decode())
  } catch {
    return null
  }
}

/** Asks a server what it says about itself. Throws an error with a text for people. */
export async function loadServerCard(address: string): Promise<ServerCard> {
  const base = getHttpBaseFromWsAddress(address, '')
  const control = new AbortController()
  const timer = setTimeout(() => control.abort(), ANSWER_TIME_MS)
  let card: ServerCard | null = null
  try {
    const response = await fetch(`${base}/api/tag`, { cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: control.signal })
    if (response.ok) card = readServerCard(await readAnswer(response), base)
    // Older servers, and those that took their tag away.
    else if (response.status === 404) throw new Error('missing')
  } catch (error) {
    throw new Error(error instanceof Error && error.message === 'missing' ? 'This server does not have this tag any more.' : 'This server cannot be reached at the moment.')
  } finally {
    clearTimeout(timer)
  }
  if (!card) throw new Error('This server gave no useful answer. Try again later.')
  return card
}
