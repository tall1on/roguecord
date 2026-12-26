import assert from 'node:assert/strict';
import test from 'node:test';
import { fromLocalTime, isTimeZone, nextStart, nextStarts, offsetAt, type Recurrence, toLocalTime, weekOfMonth } from '../src/recurrence';

const local = (text: string) => {
  const [year, month, day, hour, minute] = text.split(/[- :]/).map(Number) as [number, number, number, number, number];
  return { year, month, day, hour, minute };
};
const at = (text: string, timeZone: string) => fromLocalTime(local(text), timeZone);
const show = (ms: number, timeZone: string) => {
  const { year, month, day, hour, minute } = toLocalTime(ms, timeZone);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${year}-${two(month)}-${two(day)} ${two(hour)}:${two(minute)}`;
};
const list = (first: string, timeZone: string, recurrence: Recurrence, count: number, after = first) =>
  nextStarts({ first: at(first, timeZone), timeZone, recurrence }, at(after, timeZone), count).map((ms) => show(ms, timeZone));
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16);

const BERLIN = 'Europe/Berlin';
const NEW_YORK = 'America/New_York';

test('events keep their time of day when the clocks go forward', () => {
  const rule = { first: at('2026-03-27 20:00', BERLIN), timeZone: BERLIN, recurrence: 'daily' as const };
  assert.deepEqual(nextStarts(rule, rule.first, 3).map(utc), ['2026-03-28T19:00', '2026-03-29T18:00', '2026-03-30T18:00']);
  assert.deepEqual(list('2026-03-01 19:30', NEW_YORK, 'weekly', 2), ['2026-03-08 19:30', '2026-03-15 19:30']);
  const weekly = nextStarts({ first: at('2026-03-04 19:30', NEW_YORK), timeZone: NEW_YORK, recurrence: 'weekly' }, at('2026-03-04 19:30', NEW_YORK), 1);
  assert.deepEqual(weekly.map(utc), ['2026-03-11T23:30'], 'an hour earlier in UTC');
});

test('events keep their time of day when the clocks go back', () => {
  const rule = { first: at('2026-10-24 20:00', BERLIN), timeZone: BERLIN, recurrence: 'daily' as const };
  assert.deepEqual([rule.first, ...nextStarts(rule, rule.first, 2)].map(utc), ['2026-10-24T18:00', '2026-10-25T19:00', '2026-10-26T19:00']);
  assert.deepEqual(list('2026-10-20 08:00', BERLIN, 'biweekly', 2), ['2026-11-03 08:00', '2026-11-17 08:00']);
  assert.deepEqual(list('2026-04-01 08:00', 'Australia/Lord_Howe', 'weekly', 1), ['2026-04-08 08:00'], 'half an hour');
});

test('a time that does not exist moves, and only on that day', () => {
  assert.deepEqual(list('2026-03-28 02:30', BERLIN, 'daily', 2), ['2026-03-29 03:30', '2026-03-30 02:30']);
  assert.deepEqual(list('2026-03-07 02:15', NEW_YORK, 'daily', 2), ['2026-03-08 03:15', '2026-03-09 02:15']);
});

test('of a time that happens twice, only the first counts', () => {
  const rule = { first: at('2026-10-24 02:30', BERLIN), timeZone: BERLIN, recurrence: 'daily' as const };
  assert.deepEqual(nextStarts(rule, rule.first, 2).map(utc), ['2026-10-25T00:30', '2026-10-26T01:30']);
  assert.equal(utc(at('2026-11-01 01:30', NEW_YORK)), '2026-11-01T05:30');
});

test('monthly on a date leaves out months without it', () => {
  assert.deepEqual(list('2026-01-31 18:00', BERLIN, 'monthly_day', 4), ['2026-03-31 18:00', '2026-05-31 18:00', '2026-07-31 18:00', '2026-08-31 18:00']);
  assert.deepEqual(list('2027-12-29 18:00', BERLIN, 'monthly_day', 3), ['2028-01-29 18:00', '2028-02-29 18:00', '2028-03-29 18:00']);
});

test('monthly on a weekday keeps the week, and the fifth is the last', () => {
  assert.deepEqual([1, 7, 8, 28, 29, 31].map(weekOfMonth), [1, 1, 2, 4, -1, -1]);
  // The second Tuesday, and the last Friday.
  assert.deepEqual(list('2026-01-13 20:00', NEW_YORK, 'monthly_weekday', 3), ['2026-02-10 20:00', '2026-03-10 20:00', '2026-04-14 20:00']);
  assert.deepEqual(list('2026-01-30 20:00', BERLIN, 'monthly_weekday', 4), ['2026-02-27 20:00', '2026-03-27 20:00', '2026-04-24 20:00', '2026-05-29 20:00']);
});

test('the next start is found also after years, and never skips one', () => {
  for (const recurrence of ['daily', 'weekly', 'biweekly', 'monthly_day', 'monthly_weekday'] as const) {
    const rule = { first: at('2024-01-31 02:30', BERLIN), timeZone: BERLIN, recurrence };
    const starts = nextStarts(rule, rule.first, 700);
    assert.ok(starts.every((start, index) => start > (starts[index - 1] ?? rule.first)));
    for (const index of [0, 1, 57, 86, 300, 698]) {
      assert.equal(nextStart(rule, starts[index]!), starts[index + 1], recurrence);
      assert.equal(nextStart(rule, starts[index + 1]! - 1), starts[index + 1], recurrence);
    }
    assert.equal(nextStart(rule, rule.first - 1), rule.first);
  }
});

test('time zones', () => {
  for (const zone of [BERLIN, 'UTC', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5']) assert.ok(isTimeZone(zone), zone);
  for (const zone of ['', 'Mars/Base', '../etc', 5, null, 'x'.repeat(100), '+02:00']) assert.ok(!isTimeZone(zone), String(zone));
  assert.equal(offsetAt(Date.UTC(2026, 6, 1), 'Asia/Kolkata'), 5.5 * 3_600_000);
  assert.equal(utc(at('2026-07-01 00:15', 'Pacific/Kiritimati')), '2026-06-30T10:15');
});
