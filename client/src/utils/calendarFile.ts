import type { ServerEvent } from './events'
import { offsetAt, toLocalTime, weekdayOf, weekOfMonth, type LocalTime, type Recurrence } from './recurrence'

/**
 * Events as an iCalendar file (RFC 5545) for the calendar of the system. Single events are written in UTC. Those that
 * repeat need the rules of their time zone, so that the calendar also follows changes of the clocks.
 */
const DAY_MS = 24 * 3_600_000
const YEAR_MS = 365.25 * DAY_MS
/** How far the changes of a time zone are written down. Calendars usually know the zone by its name anyway. */
const ZONE_YEARS = 10
const MAX_LINE_BYTES = 75
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

const pad = (value: number, length = 2) => String(value).padStart(length, '0')
const stamp = ({ year, month, day, hour, minute }: LocalTime, second = 0) => `${pad(year, 4)}${pad(month)}${pad(day)}T${pad(hour)}${pad(minute)}${pad(second)}`
const utcStamp = (at: number) => `${new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`

export const escapeCalendarText = (text: string): string => text
  .replace(/\r\n?/g, '\n')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
  .replace(/[\\;,]/g, '\\$&')
  .replace(/\n/g, '\\n')

const encoder = new TextEncoder()
/** Lines have up to 75 bytes, and go on after a line break and a space. Characters are never cut. */
export const foldCalendarLine = (line: string): string => {
  let result = ''
  let bytes = 0
  for (const char of line) {
    const size = encoder.encode(char).length
    if (bytes + size > MAX_LINE_BYTES) {
      result += '\r\n '
      bytes = 1
    }
    result += char
    bytes += size
  }
  return result
}

const offsetText = (ms: number) => {
  const minutes = Math.round(Math.abs(ms) / 60_000)
  return `${ms < 0 ? '-' : '+'}${pad(Math.floor(minutes / 60))}${pad(minutes % 60)}`
}

/** When the clocks of a time zone change, with the offsets before and after. */
const findChanges = (timeZone: string, from: number, to: number) => {
  const changes: { at: number; before: number; after: number }[] = []
  let before = offsetAt(from, timeZone)
  for (let day = from + 7 * DAY_MS; day <= to; day += 7 * DAY_MS) {
    const after = offsetAt(day, timeZone)
    if (after === before) continue
    let [low, high] = [day - 7 * DAY_MS, day]
    while (high - low > 60_000) {
      const middle = low + Math.floor((high - low) / 120_000) * 60_000
      if (middle === low) break
      if (offsetAt(middle, timeZone) === before) low = middle
      else high = middle
    }
    changes.push({ at: high, before, after })
    before = after
  }
  return changes
}

const describeZone = (timeZone: string, start: number): string[] => {
  const from = Math.floor((start - YEAR_MS) / 60_000) * 60_000
  const groups = new Map<string, { before: number; after: number; starts: string[] }>()
  const add = (at: number, before: number, after: number) => {
    const key = `${before} ${after}`
    if (!groups.has(key)) groups.set(key, { before, after, starts: [] })
    // As the clocks showed it before they changed.
    groups.get(key)!.starts.push(utcStamp(at + before).slice(0, -1))
  }
  const first = offsetAt(from, timeZone)
  add(from, first, first)
  for (const { at, before, after } of findChanges(timeZone, from, start + ZONE_YEARS * YEAR_MS)) add(at, before, after)
  return [
    'BEGIN:VTIMEZONE', `TZID:${timeZone}`,
    ...[...groups.values()].flatMap(({ before, after, starts: [dtstart, ...others] }) => {
      const kind = after > before ? 'DAYLIGHT' : 'STANDARD'
      return [
        `BEGIN:${kind}`, `DTSTART:${dtstart}`, ...(others.length ? [`RDATE:${others.join(',')}`] : []),
        `TZOFFSETFROM:${offsetText(before)}`, `TZOFFSETTO:${offsetText(after)}`, `END:${kind}`
      ]
    }),
    'END:VTIMEZONE'
  ]
}

const describeRule = (recurrence: Recurrence, first: LocalTime): string => {
  switch (recurrence) {
    case 'daily': return 'FREQ=DAILY'
    case 'weekly': return 'FREQ=WEEKLY'
    case 'biweekly': return 'FREQ=WEEKLY;INTERVAL=2'
    case 'monthly_day': return `FREQ=MONTHLY;BYMONTHDAY=${first.day}`
    case 'monthly_weekday': return `FREQ=MONTHLY;BYDAY=${weekOfMonth(first.day)}${WEEKDAYS[weekdayOf(first)]}`
  }
}

export type CalendarEvent = Pick<ServerEvent, 'id' | 'name' | 'first_starts_at' | 'starts_at' | 'ends_at' | 'time_zone' | 'recurrence' | 'reminder_minutes' | 'status'>
  & { description: string; place: string; url: string }

export const createCalendarFile = (event: CalendarEvent, now = Date.now()): string => {
  const { starts_at, ends_at, recurrence, time_zone } = event
  const times: string[] = []
  if (recurrence) {
    const first = toLocalTime(event.first_starts_at, time_zone)
    // On the day of a change of the clocks the event can start at another time, which must not become the rule.
    const start = { ...toLocalTime(starts_at, time_zone), hour: first.hour, minute: first.minute }
    times.push(`DTSTART;TZID=${time_zone}:${stamp(start)}`)
    if (ends_at !== null) times.push(`DTEND;TZID=${time_zone}:${stamp(toLocalTime(ends_at, time_zone))}`)
    times.push(`RRULE:${describeRule(recurrence, first)}`)
  } else {
    times.push(`DTSTART:${utcStamp(starts_at)}`)
    if (ends_at !== null) times.push(`DTEND:${utcStamp(ends_at)}`)
  }
  const reminder = event.reminder_minutes === null ? [] : [
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeCalendarText(event.name)}`, `TRIGGER:-PT${event.reminder_minutes}M`, 'END:VALARM'
  ]
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RogueCord//Events//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    ...(recurrence ? describeZone(time_zone, starts_at) : []),
    'BEGIN:VEVENT', `UID:${event.id}@roguecord`, `DTSTAMP:${utcStamp(now)}`, ...times,
    `SUMMARY:${escapeCalendarText(event.name)}`,
    ...(event.description ? [`DESCRIPTION:${escapeCalendarText(event.description)}`] : []),
    ...(event.place ? [`LOCATION:${escapeCalendarText(event.place)}`] : []),
    `URL:${event.url}`, `STATUS:${event.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`,
    ...reminder, 'END:VEVENT', 'END:VCALENDAR'
  ].map((line) => `${foldCalendarLine(line)}\r\n`).join('')
}
