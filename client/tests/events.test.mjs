import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { loadModules } from './loadModule.mjs'

let events, calendar
before(async () => {
  [events, calendar] = await loadModules('/src/utils/events.ts', '/src/utils/calendarFile.ts')
})

const HOUR = 3_600_000
const event = (more = {}) => {
  const starts_at = Date.UTC(2026, 0, 13, 19)
  return {
    id: 'e1', name: 'Game night', description: '', place: 'Town hall', url: 'https://a.example/event/e1', first_starts_at: starts_at, starts_at, ends_at: starts_at + 2 * HOUR,
    time_zone: 'Europe/Berlin', recurrence: null, reminder_minutes: null, status: 'planned', ...more
  }
}
/** The lines, after they are put together again. */
const read = (more, now = 0) => calendar.createCalendarFile(event(more), now).replace(/\r\n /g, '').split('\r\n')

test('a single event as calendar file', () => {
  assert.deepEqual(read({}), [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RogueCord//Events//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', 'UID:e1@roguecord',
    'DTSTAMP:19700101T000000Z', 'DTSTART:20260113T190000Z', 'DTEND:20260113T210000Z', 'SUMMARY:Game night', 'LOCATION:Town hall', 'URL:https://a.example/event/e1',
    'STATUS:CONFIRMED', 'END:VEVENT', 'END:VCALENDAR', ''
  ])
  const lines = read({ ends_at: null, reminder_minutes: 15, status: 'cancelled' })
  assert.ok(!lines.some((line) => line.startsWith('DTEND')))
  assert.ok(lines.includes('TRIGGER:-PT15M') && lines.includes('STATUS:CANCELLED'))
})

test('nothing in a text can add lines to a calendar file', () => {
  const evil = 'a,b;c\\d\r\nEND:VEVENT\rX:1\n\u0000\u2028é'
  const lines = read({ name: evil, description: evil, place: evil })
  const escaped = 'a\\,b\\;c\\\\d\\nEND:VEVENT\\nX:1\\n \u2028é'
  for (const name of ['SUMMARY', 'DESCRIPTION', 'LOCATION']) assert.ok(lines.includes(`${name}:${escaped}`), name)
  assert.equal(lines.filter((line) => line === 'END:VEVENT').length, 1)
})

test('long lines are folded without cutting characters', () => {
  const file = calendar.createCalendarFile(event({ name: '🎉é'.repeat(60) }), 0)
  const lines = file.split('\r\n')
  assert.ok(lines.every((line) => Buffer.byteLength(line) <= 75))
  assert.ok(!file.includes('\ufffd'))
  assert.ok(file.replace(/\r\n /g, '').includes(`SUMMARY:${'🎉é'.repeat(60)}\r\n`))
})

test('repeating events have a rule and the changes of their time zone', () => {
  const rule = (recurrence, more) => read({ recurrence, ...more }).find((line) => line.startsWith('RRULE'))
  assert.equal(rule('daily'), 'RRULE:FREQ=DAILY')
  assert.equal(rule('weekly'), 'RRULE:FREQ=WEEKLY')
  assert.equal(rule('biweekly'), 'RRULE:FREQ=WEEKLY;INTERVAL=2')
  assert.equal(rule('monthly_day'), 'RRULE:FREQ=MONTHLY;BYMONTHDAY=13')
  assert.equal(rule('monthly_weekday'), 'RRULE:FREQ=MONTHLY;BYDAY=2TU')
  assert.equal(rule('monthly_weekday', { first_starts_at: Date.UTC(2026, 0, 30, 19), starts_at: Date.UTC(2026, 0, 30, 19), ends_at: null }), 'RRULE:FREQ=MONTHLY;BYDAY=-1FR')

  const lines = read({ recurrence: 'weekly' })
  assert.ok(lines.includes('DTSTART;TZID=Europe/Berlin:20260113T200000') && lines.includes('DTEND;TZID=Europe/Berlin:20260113T220000'))
  const daylight = lines.slice(lines.indexOf('BEGIN:DAYLIGHT'), lines.indexOf('END:DAYLIGHT'))
  assert.ok(daylight.includes('TZOFFSETFROM:+0100') && daylight.includes('TZOFFSETTO:+0200'))
  // As the clocks showed it before they changed: 29 March 2026 and 25 October 2026.
  assert.ok(daylight.join().includes('20260329T020000'), daylight.join())
  assert.ok(lines.join().includes('20261025T030000'))
  assert.equal(lines.indexOf('BEGIN:VTIMEZONE') < lines.indexOf('BEGIN:VEVENT'), true)
  assert.ok(!read({ recurrence: 'daily', time_zone: 'Asia/Tokyo' }).includes('BEGIN:DAYLIGHT'))
})

test('names of calendar files', () => {
  assert.equal(events.calendarFileName('Game night: 5/6 "x" ü'), 'Game-night-56-x-ü.ics')
  assert.equal(events.calendarFileName('../..'), 'event.ics')
})

test('how an event repeats', () => {
  const at = (day, month = 0) => Date.UTC(2026, month, day, 19)
  const describe = (recurrence, day, month) => events.describeRecurrence(recurrence, at(day, month), 'Europe/Berlin')
  assert.equal(describe('daily', 13), 'Every day')
  assert.equal(describe('weekly', 13), 'Every week on Tuesday')
  assert.equal(describe('biweekly', 13), 'Every two weeks on Tuesday')
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map((day) => describe('monthly_day', day).split(' ').at(-1)),
    ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st'])
  assert.equal(describe('monthly_weekday', 13), 'Every month on the second Tuesday')
  assert.equal(describe('monthly_weekday', 30), 'Every month on the last Friday')
  // It is another day already where it was planned.
  assert.equal(events.describeRecurrence('weekly', at(13), 'Asia/Tokyo'), 'Every week on Wednesday')
})

test('links to events', () => {
  const link = events.createEventLink('wss://chat.example:1337', 'abc-1')
  assert.equal(link, 'https://chat.example:1337/event/abc-1')
  assert.equal(events.createEventLink('ws://localhost:1337/', 'a'), 'http://localhost:1337/event/a')
  assert.deepEqual(events.findEventLinks(`come <${link}> or ${link} and http://x/event/b`), ['abc-1', 'b'])
  assert.deepEqual(events.findEventLinks('/event/x https://a/events/b'), [])
  for (const only of [link, `<${link}>`, ` ${link}\n`]) assert.ok(events.isOnlyEventLink(only))
  for (const more of [`see ${link}`, `${link} ${link}`, '', 'https://a.example']) assert.ok(!events.isOnlyEventLink(more), more)
})

test('times that cannot be used', () => {
  const now = Date.UTC(2026, 0, 1)
  const problem = (start, end, recurrence = null, hasStarted = false) => events.getTimeProblem({ start, end, recurrence, hasStarted }, now)
  assert.equal(problem(now + HOUR, null), null)
  assert.equal(problem(now + HOUR, now + 2 * HOUR, 'daily'), null)
  assert.match(problem(null, null), /when it starts/)
  assert.match(problem(now - HOUR, null), /future/)
  assert.equal(problem(now - HOUR, now + HOUR, null, true), null)
  assert.match(problem(now + HOUR, now + HOUR), /after the start/)
  assert.match(problem(now + HOUR, now + 25 * HOUR, 'daily'), /before it repeats/)
  for (const value of ['', 'x', '2026-13-01T00:00', '2026-01']) assert.equal(events.fromDateInput(value), null)
  const minute = Math.floor(Date.now() / 60_000) * 60_000
  assert.equal(events.fromDateInput(events.toDateInput(minute)), minute)
})
