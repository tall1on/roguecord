import type { TimeFormat } from '../../../server/src/messageText'

export type { TimeFormat }

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, YEAR = 365.25 * DAY
const UNITS: [Intl.RelativeTimeFormatUnit, number, number][] = [
  ['minute', MINUTE, HOUR], ['hour', HOUR, DAY], ['day', DAY, 30 * DAY], ['month', YEAR / 12, YEAR], ['year', YEAR, Infinity]
]
let relative: Intl.RelativeTimeFormat | undefined

/** A moment compared to now, such as "in 2 hours" or "3 days ago". */
export const formatRelative = (at: number, now = Date.now()): string => {
  const distance = at - now
  const length = Math.abs(distance)
  if (length < MINUTE / 2) return 'now'
  relative ??= new Intl.RelativeTimeFormat('en', { numeric: 'always' })
  for (const [unit, size, limit] of UNITS) {
    const count = Math.round(distance / size)
    // 59.7 minutes are an hour.
    if (Math.abs(count) * size < limit) return relative.format(count, unit)
  }
  return ''
}

const STYLES: Record<Exclude<TimeFormat, 'R'>, Intl.DateTimeFormatOptions> = {
  t: { timeStyle: 'short' }, T: { timeStyle: 'medium' }, d: { dateStyle: 'short' }, D: { dateStyle: 'long' },
  f: { dateStyle: 'long', timeStyle: 'short' }, F: { dateStyle: 'full', timeStyle: 'short' }
}

/** A `<t:…>` of a message in the time zone of this device. It also runs in workers, which do not know the settings. */
export const formatTimestamp = (at: number, format: TimeFormat, hour12?: boolean, now = Date.now()): string => {
  if (format === 'R') return formatRelative(at, now)
  const style = STYLES[format]
  return new Date(at).toLocaleString([], { ...style, ...(style.timeStyle ? { hour12 } : {}) })
}
