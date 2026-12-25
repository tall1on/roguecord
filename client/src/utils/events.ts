import type { Recurrence } from './recurrence'
import { nextStarts, SHORTEST_GAP_MS, toLocalTime, weekdayOf, weekOfMonth } from './recurrence'
import { formatClock } from './timeFormat'

export type EventStatus = 'planned' | 'running' | 'over' | 'cancelled'
/** An event as the server sends it. Times are milliseconds since 1970. */
export type ServerEvent = {
  id: string
  creator_id: string
  name: string
  description: string
  /** Either a voice channel or any other place. */
  channel_id: string | null
  location: string | null
  first_starts_at: number
  starts_at: number
  ends_at: number | null
  time_zone: string
  recurrence: Recurrence | null
  status: EventStatus
  reminder_minutes: number | null
  finished_at: number | null
  image_url: string | null
  interested: number
  created_at: number
}

export const MAX_NAME = 100
export const MAX_DESCRIPTION = 1000
export const MAX_LOCATION = 100

const MINUTE = 60, HOUR = 60 * MINUTE
/** In minutes. */
export const REMINDERS: [string, number | null][] = [
  ['No reminder', null], ['5 minutes before', 5], ['10 minutes before', 10], ['15 minutes before', 15], ['30 minutes before', 30], ['1 hour before', HOUR / 60],
  ['3 hours before', 3 * HOUR / 60], ['1 day before', 24 * HOUR / 60]
]

export const isOpenEvent = ({ status }: Pick<ServerEvent, 'status'>) => status === 'planned' || status === 'running'
/** Running ones first, then what comes next. */
export const byTime = (a: ServerEvent, b: ServerEvent) =>
  Number(b.status === 'running') - Number(a.status === 'running') || a.starts_at - b.starts_at || a.name.localeCompare(b.name)
export const byLatest = (a: ServerEvent, b: ServerEvent) => (b.finished_at ?? b.starts_at) - (a.finished_at ?? a.starts_at)

/** The device's own time zone. */
export const getTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

const dayText = (date: Date) => date.toLocaleDateString([], {
  weekday: 'short', day: 'numeric', month: 'short', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' })
})
/** A day and time in the time zone and format of the reader. */
export const formatEventTime = (at: number) => `${dayText(new Date(at))}, ${formatClock(new Date(at))}`

export const formatEventSpan = ({ starts_at, ends_at }: Pick<ServerEvent, 'starts_at' | 'ends_at'>): string => {
  const start = formatEventTime(starts_at)
  if (ends_at === null) return start
  const isSameDay = new Date(starts_at).toDateString() === new Date(ends_at).toDateString()
  return `${start} – ${isSameDay ? formatClock(new Date(ends_at)) : formatEventTime(ends_at)}`
}

const ORDINALS: Record<number, string> = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', [-1]: 'last' }
const ordinal = (day: number) => `${day}${{ 1: 'st', 2: 'nd', 3: 'rd' }[day > 10 && day < 14 ? 0 : day % 10] ?? 'th'}`
const weekdayName = (weekday: number) => new Date(Date.UTC(2023, 0, 1 + weekday)).toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' })

/** How an event with this first start repeats, such as "Every month on the second Tuesday". */
export const describeRecurrence = (recurrence: Recurrence, first: number, timeZone: string): string => {
  const time = toLocalTime(first, timeZone)
  const weekday = weekdayName(weekdayOf(time))
  switch (recurrence) {
    case 'daily': return 'Every day'
    case 'weekly': return `Every week on ${weekday}`
    case 'biweekly': return `Every two weeks on ${weekday}`
    case 'monthly_day': return `Every month on the ${ordinal(time.day)}`
    case 'monthly_weekday': return `Every month on the ${ORDINALS[weekOfMonth(time.day)]} ${weekday}`
  }
}

/** The starts after the shown one. */
export const getFollowingStarts = (event: Pick<ServerEvent, 'first_starts_at' | 'starts_at' | 'time_zone' | 'recurrence'>, count: number): number[] =>
  event.recurrence ? nextStarts({ first: event.first_starts_at, timeZone: event.time_zone, recurrence: event.recurrence }, event.starts_at, count) : []

const two = (value: number) => String(value).padStart(2, '0')
/** For `<input type="datetime-local">`, which knows no time zones and so means the one of the device. */
export const toDateInput = (at: number): string => {
  const date = new Date(at)
  return `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`
}
export const fromDateInput = (value: string): number | null => {
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? new Date(value).getTime() : NaN
  return Number.isNaN(at) ? null : at
}

/** Why these times cannot be used, or null. The server checks it again. */
export const getTimeProblem = (
  { start, end, recurrence, hasStarted }: { start: number | null; end: number | null; recurrence: Recurrence | null; hasStarted: boolean }, now = Date.now()
): string | null => {
  if (start === null) return 'Choose when it starts'
  if (!hasStarted && start < now - 60_000) return 'The start has to be in the future'
  if (end === null) return null
  if (end <= start) return 'The end has to be after the start'
  return recurrence && end - start >= SHORTEST_GAP_MS[recurrence] ? 'The event has to end before it repeats' : null
}

/** A name for the calendar file that every system accepts. */
export const calendarFileName = (name: string): string =>
  `${name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'event'}.ics`

// --- Links ---

const LINK = /^https?:\/\/[^\s/<>]+(?:\/[^\s<>]*)?\/event\/([\w-]{1,64})\/?$/i

/** Leads to the event for whoever is on the server. */
export const createEventLink = (address: string, eventId: string) => `${address.replace(/^ws(s?):/i, 'http$1:').replace(/\/+$/, '')}/event/${eventId}`
export const readEventLink = (url: string): string | null => LINK.exec(url)?.[1] ?? null

const CONTENT_LINK = /<?(https?:\/\/[^\s<>]+\/event\/[\w-]{1,64}\/?)>?/gi
/** The events that a message links to. */
export const findEventLinks = (content: string): string[] => content.includes('/event/')
  ? [...new Set([...content.matchAll(CONTENT_LINK)].flatMap(([, url]) => readEventLink(url!) ?? []))] : []
/** Whether there is nothing in a message but one link to an event. */
export const isOnlyEventLink = (content: string): boolean => readEventLink(content.trim().replace(/^<(.*)>$/, '$1')) !== null
