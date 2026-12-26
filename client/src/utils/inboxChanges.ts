import { MAX_REVISION, MAX_TEXT, readTime, readVersion } from './inboxContent'
import { isId, type Changeable, type Edited, type Letter, type MessageRef, type Person, type Reaction, type Version } from './inboxTypes'

// Edits, deletions and reactions are messages of their own, which can arrive in any order, twice, or before the message
// they belong to. The latest one of a person counts, so every device ends with the same.

/** One person can put this many emojis on a message. */
export const MAX_REACTIONS = 20
const MAX_EMOJI = 40
const PEOPLE_PER_CONTENT = 80

export type Change =
  /** Changes a message of the sender. */
  | { kind: 'edit'; ref: string; text: string; edited: Edited }
  | { kind: 'delete'; ref: string }
  | { kind: 'react'; to: string; ref: string; reaction: Reaction }
/** A change whose message is not here yet. */
export type Mark = Changeable & MessageRef & { at: number; by: string }
type PersonEntry = Person & { person: string }

const isNewer = (next: Version, last?: Version) => !last || next.rev > last.rev || (next.rev === last.rev && next.id > last.id)
export const nextRevision = (last?: Version) => Math.min((last?.rev ?? 0) + 1, MAX_REVISION)

export const isEmoji = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_EMOJI
  && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value) && /^[\p{Emoji}\p{Emoji_Component}\u200d\ufe0f\u20e3]+$/u.test(value)

/** Reads what arrived as a change. `id` is the id of the packet it came in. */
export function readChange(content: any, id: string): Change | null {
  if (!isId(content?.ref)) return null
  const { kind, ref } = content
  if (kind === 'delete') return { kind, ref }
  const version = readVersion({ rev: content.rev, id })
  if (!version) return null
  if (kind === 'edit' && typeof content.text === 'string' && content.text.length <= MAX_TEXT) {
    return { kind, ref, text: content.text, edited: { ...version, time: readTime(content.time) } }
  }
  if (kind === 'react' && isId(content.to) && Array.isArray(content.emojis) && content.emojis.length <= MAX_REACTIONS && content.emojis.every(isEmoji)) {
    return { kind, ref, to: content.to, reaction: { ...version, emojis: [...new Set<string>(content.emojis)] } }
  }
  return null
}

/** The message that a change of `sender` is about. Everything but reactions is only possible for their own. */
export const changeTarget = (change: Change, sender: string): MessageRef => ({ sender: change.kind === 'react' ? change.to : sender, id: change.ref })

const DELETED: Partial<Letter> = {
  deleted: true, text: '', image: undefined, file: undefined, call: undefined, reply: undefined,
  edited: undefined, reactions: undefined, awaiting: undefined
}

/** Applies a change of `sender` to their message or to a mark. Returns whether something is different now. */
export function applyChange(target: Changeable, change: Change, sender: string): boolean {
  if (target.deleted) return false
  switch (change.kind) {
    case 'delete':
      Object.assign(target, DELETED)
      return true
    case 'edit': {
      // Only messages with something else in them can lose their text.
      const letter = target as Partial<Letter>
      if (!isNewer(change.edited, target.edited) || (letter.members && !change.text.trim() && !letter.image && !letter.file)) return false
      target.text = change.text
      target.edited = change.edited
      return true
    }
    case 'react': {
      const { members } = target as Partial<Letter>
      if ((members && !members.includes(sender)) || !isNewer(change.reaction, target.reactions?.[sender])) return false
      target.reactions = { ...target.reactions, [sender]: change.reaction }
      return true
    }
  }
}

/** Applies what was here before the message. */
export function applyMark(letter: Letter, mark: Mark) {
  if (mark.deleted) return void applyChange(letter, { kind: 'delete', ref: letter.id }, letter.sender)
  if (mark.edited) applyChange(letter, { kind: 'edit', ref: letter.id, text: mark.text, edited: mark.edited }, letter.sender)
  for (const [person, reaction] of Object.entries(mark.reactions ?? {})) {
    applyChange(letter, { kind: 'react', to: letter.sender, ref: letter.id, reaction }, person)
  }
}

/** What people reacted with, in the order of who is in the conversation. */
export function countReactions(letter: Pick<Letter, 'members' | 'reactions'>) {
  const people = new Map<string, string[]>()
  for (const person of letter.members) for (const emoji of letter.reactions?.[person]?.emojis ?? []) {
    if (!people.has(emoji)) people.set(emoji, [])
    people.get(emoji)!.push(person)
  }
  return [...people].map(([emoji, from]) => ({ emoji, people: from }))
}

// --- Decisions about people, only between the devices of one user ---

export function readPeople(content: any): PersonEntry[] {
  if (!Array.isArray(content?.people) || content.people.length > PEOPLE_PER_CONTENT) return []
  return content.people.flatMap((entry: any) => {
    const version = readVersion(entry)
    return version && isId(entry.person) ? [{ ...version, person: entry.person, blocked: entry.blocked === true, verified: entry.verified === true }] : []
  })
}

export function applyPerson(people: Record<string, Person>, { person, ...entry }: PersonEntry): boolean {
  if (!isNewer(entry, people[person])) return false
  people[person] = entry
  return true
}

export function packPeople(people: Record<string, Person>) {
  const all = Object.entries(people).map(([person, entry]) => ({ person, ...entry }))
  return Array.from({ length: Math.ceil(all.length / PEOPLE_PER_CONTENT) }, (_, index) =>
    ({ kind: 'people', people: all.slice(index * PEOPLE_PER_CONTENT, (index + 1) * PEOPLE_PER_CONTENT) }))
}
