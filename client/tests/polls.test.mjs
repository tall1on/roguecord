import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { loadModules } from './loadModule.mjs'

let polls, text, html, timestamps
before(async () => {
  [polls, text, html, timestamps] = await loadModules('/src/utils/polls.ts', '/src/utils/messageText.ts', '/src/utils/messageHtml.ts', '/src/utils/timestamps.ts')
})

const poll = (more = {}) => ({
  question: 'Q', answers: [{ id: 1, text: 'A', emoji: null }, { id: 2, text: 'B', emoji: null }, { id: 3, text: 'C', emoji: null }],
  multiple: false, anonymous: false, results: 'always', ends_at: null, ended_at: null, voters: 3, counts: [2, 1, 0], ...more
})
const show = (...args) => polls.readPollRows(...args).map(({ votes, percent, own, won }) => [votes, percent, own, won])

test('results of a poll', () => {
  assert.deepEqual(show(poll(), { answers: [1], voters: 3, counts: [2, 1, 0] }), [[2, 67, true, false], [1, 33, false, false], [0, 0, false, false]])
  assert.deepEqual(show(poll({ counts: null }), undefined), [[null, 0, false, false], [null, 0, false, false], [null, 0, false, false]])
  assert.deepEqual(show(poll({ counts: null }), { answers: [2], voters: 4, counts: [1, 3, 0] })[1], [3, 75, true, false], 'for those who voted')
  assert.deepEqual(show(poll({ ended_at: 1, counts: [1, 1, 0], voters: 2 }), undefined).map(([, , , won]) => won), [true, true, false])
  assert.deepEqual(show(poll({ ended_at: 1, counts: [0, 0, 0], voters: 0 }), undefined).map(([, , , won]) => won), [false, false, false])
})

test('what is missing in a new poll', () => {
  const problem = (question, ...answers) => polls.getPollProblem(question, answers.map((entry) => ({ text: entry })))
  assert.equal(problem('Q', 'a', 'b'), null)
  assert.match(problem(' ', 'a', 'b'), /question/)
  assert.match(problem('Q', 'a', ' '), /every answer/)
  assert.match(problem('Q', 'a  b', 'A B'), /different/)
})

const names = { users: new Map(), roles: new Map(), channels: new Map() }

test('escaped text shows up as it was typed', () => {
  for (const typed of ['*a* _b_ __c__ ~~d~~ ||e|| `f` ```g```', '<@u1> <#c1> <t:0:R> @everyone', 'https://a.example [a](https://b.example)', '# a', '> a', '- a', '¯\\_(ツ)_/¯', '\\*', '1. a']) {
    const escaped = text.escapeMessageText(typed)
    assert.equal(text.toPlainText(`x ${escaped}`, names), `x ${typed}`)
    assert.ok(text.readMessageText(`x ${escaped}`).every((node) => node.type === 'text'), typed)
  }
})

test('moments in messages', () => {
  const at = Date.UTC(2026, 0, 2, 3, 4, 5)
  const seconds = at / 1000
  const nodes = (content) => text.readMessageText(content)
  assert.deepEqual(nodes(`<t:${seconds}>`), [{ type: 'time', at, format: 'f' }])
  for (const format of 'tTdDfFR') assert.deepEqual(nodes(`<t:${seconds}:${format}>`), [{ type: 'time', at, format }])
  for (const other of ['<t:>', '<t:1:x>', '<t:1.5>', '<t:99999999999999>', '<t:8640000000001>', '\\<t:1>', '`<t:1>`', '<t:1:R']) {
    assert.ok(nodes(other).every(({ type }) => type !== 'time'), other)
  }
  const shown = html.renderMessageHtml(`at **<t:${seconds}:R>**`, names)
  assert.match(shown, /<strong><time class="msg-time" datetime="2026-01-02T03:04:05\.000Z" data-format="R">[^<]+<\/time><\/strong>/)
  assert.equal(text.toPlainText(`<t:${seconds}:D>`, names), timestamps.formatTimestamp(at, 'D'))
})

test('relative times', () => {
  const now = Date.UTC(2026, 5, 1)
  const minute = 60_000, hour = 60 * minute, day = 24 * hour
  const cases = [
    [0, 'now'], [29_000, 'now'], [31_000, 'in 1 minute'], [-5 * minute, '5 minutes ago'], [59.7 * minute, 'in 1 hour'], [2 * hour, 'in 2 hours'], [23.8 * hour, 'in 1 day'],
    [-3 * day, '3 days ago'], [29.8 * day, 'in 1 month'], [90 * day, 'in 3 months'], [364 * day, 'in 1 year'], [-800 * day, '2 years ago']
  ]
  for (const [distance, expected] of cases) assert.equal(timestamps.formatRelative(now + distance, now), expected)
})
