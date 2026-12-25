/** A point in time in the format of the reader: only the time when it is today. */
export const formatMoment = (ms: number, now = Date.now()): string => {
  const date = new Date(ms)
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === new Date(now).toDateString()) return time
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return `${date.toLocaleDateString([], { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })}, ${time}`
}

const UNITS: [string, number][] = [['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]]

/** Seconds in the largest unit that fits evenly, such as "10 minutes". */
export const formatSpan = (seconds: number): string => {
  const [name, size] = UNITS.find(([, length]) => seconds >= length && seconds % length === 0) ?? UNITS.at(-1)!
  const count = Math.round(seconds / size)
  return `${count} ${name}${count === 1 ? '' : 's'}`
}

const MINUTE = 60, HOUR = 3600, DAY = 86400
export const TIMEOUT_SPANS = [MINUTE, 5 * MINUTE, 10 * MINUTE, 30 * MINUTE, HOUR, 6 * HOUR, DAY, 3 * DAY, 7 * DAY, 14 * DAY, 28 * DAY]
export const BAN_SPANS = [HOUR, 6 * HOUR, DAY, 3 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 90 * DAY, 180 * DAY, 365 * DAY]
