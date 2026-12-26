/**
 * When repeating events happen. This file has no imports on purpose: the client uses it too, so both sides always come
 * to the same dates.
 *
 * An event keeps its time of day in the time zone it was planned in. If the clocks skip that time in spring, the event
 * starts as much later (02:30 becomes 03:30), and if it happens twice in autumn, the first one counts, as in calendars
 * (RFC 5545). Months without the 29th, 30th or 31st are left out.
 */
export const RECURRENCES = ['daily', 'weekly', 'biweekly', 'monthly_day', 'monthly_weekday'] as const;
export type Recurrence = typeof RECURRENCES[number];
export const isRecurrence = (value: unknown): value is Recurrence => RECURRENCES.includes(value as Recurrence);

/** `first` is the first start, in milliseconds. */
export type RecurrenceRule = { first: number; timeZone: string; recurrence: Recurrence };
/** What a clock on the wall shows. Months count from 1. */
export type LocalTime = { year: number; month: number; day: number; hour: number; minute: number };

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The shortest time between two starts. A day in spring has only 23 hours. */
export const SHORTEST_GAP_MS: Record<Recurrence, number> = {
  daily: 23 * HOUR_MS, weekly: 7 * DAY_MS - HOUR_MS, biweekly: 14 * DAY_MS - HOUR_MS, monthly_day: 28 * DAY_MS - HOUR_MS, monthly_weekday: 28 * DAY_MS - HOUR_MS
};

const formats = new Map<string, Intl.DateTimeFormat>();
const formatOf = (timeZone: string): Intl.DateTimeFormat => {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
    });
    if (formats.size > 100) formats.clear();
    formats.set(timeZone, format);
  }
  return format;
};

/** Whether this is the name of a time zone, such as Europe/Berlin. */
export const isTimeZone = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][\w+\-/]*$/.test(value)) return false;
  try {
    formatOf(value);
    return true;
  } catch {
    return false;
  }
};

const readClock = (at: number, timeZone: string) => {
  const parts: Record<string, number> = {};
  for (const { type, value } of formatOf(timeZone).formatToParts(at)) parts[type] = Number(value);
  return parts as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;
};

export const toLocalTime = (at: number, timeZone: string): LocalTime => {
  const { year, month, day, hour, minute } = readClock(at, timeZone);
  return { year, month, day, hour, minute };
};

/** How far the clocks are ahead of UTC at this moment, in milliseconds. */
export const offsetAt = (at: number, timeZone: string): number => {
  const { year, month, day, hour, minute, second } = readClock(at, timeZone);
  return Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(at / 1000) * 1000;
};

export const fromLocalTime = ({ year, month, day, hour, minute }: LocalTime, timeZone: string): number => {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const before = offsetAt(wall - DAY_MS, timeZone);
  const after = offsetAt(wall + DAY_MS, timeZone);
  if (offsetAt(wall - before, timeZone) === before) return wall - before;
  return offsetAt(wall - after, timeZone) === after ? wall - after : wall - before;
};

const addDays = (time: LocalTime, days: number): LocalTime => {
  const date = new Date(Date.UTC(time.year, time.month - 1, time.day + days));
  return { ...time, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
};
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
export const weekdayOf = ({ year, month, day }: Pick<LocalTime, 'year' | 'month' | 'day'>) => new Date(Date.UTC(year, month - 1, day)).getUTCDay();
/** Which of the same weekdays of its month a day is: 1 to 4, or -1 for the fifth, because that is always the last. */
export const weekOfMonth = (day: number) => day > 28 ? -1 : Math.ceil(day / 7);

/** The start number `index` after the first, or null in months that have no such day. */
const startAt = (first: LocalTime, recurrence: Recurrence, index: number): LocalTime | null => {
  if (recurrence === 'daily') return addDays(first, index);
  if (recurrence === 'weekly') return addDays(first, index * 7);
  if (recurrence === 'biweekly') return addDays(first, index * 14);
  const months = first.month - 1 + index;
  const year = first.year + Math.floor(months / 12);
  const month = months % 12 + 1;
  const length = daysInMonth(year, month);
  if (recurrence === 'monthly_day') return first.day <= length ? { ...first, year, month } : null;
  const weekday = weekdayOf(first);
  const week = weekOfMonth(first.day);
  const day = week === -1
    ? length - (weekdayOf({ year, month, day: length }) - weekday + 7) % 7
    : 1 + (weekday - weekdayOf({ year, month, day: 1 }) + 7) % 7 + (week - 1) * 7;
  return { ...first, year, month, day };
};

/** The first start after this moment. */
export const nextStart = ({ first, timeZone, recurrence }: RecurrenceRule, after: number): number => {
  if (after < first) return first;
  const start = toLocalTime(first, timeZone);
  const days = { daily: 1, weekly: 7, biweekly: 14, monthly_day: 31, monthly_weekday: 31 }[recurrence];
  // A little too early, and then forward.
  for (let index = Math.max(1, Math.floor((after - first) / (days * DAY_MS)) - 1); ; index++) {
    const local = startAt(start, recurrence, index);
    const at = local && fromLocalTime(local, timeZone);
    if (at !== null && at > after) return at;
  }
};

/** The next `count` starts after this moment. */
export const nextStarts = (rule: RecurrenceRule, after: number, count: number): number[] => {
  const starts: number[] = [];
  while (starts.length < count) starts.push(nextStart(rule, starts.at(-1) ?? after));
  return starts;
};
