import type { Thread } from '../stores/chat/types'

export type ThreadFilter = {
  /** Without it, both. */
  archived?: boolean
  search: string
  /** A thread needs all of them. */
  tagIds: readonly string[]
  sort: 'activity' | 'created'
}

const MAX_SUGGESTED_NAME = 60

const fold = (text: string) => text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase()
const wordsOf = (text: string) => fold(text).split(/\s+/).filter(Boolean)

/** The same rules as on the server. */
export const matchesThread = (thread: Thread, { archived, search, tagIds }: ThreadFilter): boolean => {
  const name = fold(thread.name)
  return (archived === undefined || thread.archived === archived) && tagIds.every((id) => thread.tag_ids.includes(id)) && wordsOf(search).every((word) => name.includes(word))
}

/** Newest first. Pinned posts are above all others while nobody looks for something. */
export const sortThreads = (threads: readonly Thread[], { search, tagIds, sort }: ThreadFilter): Thread[] => {
  const pinnedFirst = !wordsOf(search).length && !tagIds.length
  const timeOf = (thread: Thread) => sort === 'activity' ? thread.last_activity_at : thread.created_at
  return [...threads].sort((a, b) => (pinnedFirst ? Number(b.pinned) - Number(a.pinned) : 0) || timeOf(b) - timeOf(a) || (a.id < b.id ? 1 : -1))
}

/** The list after a thread was created or changed. `isComplete` is false while there are more pages. */
export const placeThread = (threads: readonly Thread[], thread: Thread, filter: ThreadFilter, isComplete: boolean): Thread[] => {
  const others = threads.filter(({ id }) => id !== thread.id)
  if (!matchesThread(thread, filter)) return others
  const next = sortThreads([...others, thread], filter)
  // Behind everything that is loaded, it belongs to a later page.
  return !isComplete && next.at(-1) === thread && others.length ? others : next
}

/** The name for a thread about a message: its first line, cut between words. */
export const suggestThreadName = (text: string): string => {
  const line = text.split('\n').map((entry) => entry.trim()).find(Boolean) ?? ''
  if (line.length <= MAX_SUGGESTED_NAME) return line
  const cut = line.slice(0, MAX_SUGGESTED_NAME)
  return `${(/^(.+)\s\S*$/.exec(cut)?.[1] ?? cut).trimEnd()}…`
}

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`
/** The first message of a post is the post itself. */
export const describeCount = (thread: Thread, isPost: boolean): string => isPost
  ? count(Math.max(0, thread.message_count - 1), 'reply', 'replies')
  : count(thread.message_count, 'message', 'messages')
