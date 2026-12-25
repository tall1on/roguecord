import assert from 'node:assert/strict'
import test from 'node:test'
import { findSearchTerms, getDayStart, getSearchPayload, getSearchTerms, hasSearch } from '../src/utils/messageSearchCore.ts'

const filters = (extra = {}) => ({ query: '', authorId: null, channelId: null, has: [], since: '', until: '', ...extra })
const marked = (text, query) => findSearchTerms(text, getSearchTerms(query)).map(([start, end]) => text.slice(start, end))

test('a channel alone is no search, every other filter is', () => {
  assert.equal(hasSearch(filters({ query: '  ', channelId: 'c' })), false)
  for (const extra of [{ query: 'x' }, { authorId: 'a' }, { has: ['link'] }, { since: '2026-01-01' }, { until: '2026-01-01' }]) assert.equal(hasSearch(filters(extra)), true)
})

test('days are local and both ends are included', () => {
  assert.equal(getDayStart('2026-03-28'), new Date(2026, 2, 28).toISOString())
  assert.equal(getDayStart('nonsense'), null)
  const payload = getSearchPayload(filters({ query: ' a ', since: '2026-12-31', until: '2026-12-31' }))
  assert.deepEqual([payload.query, payload.after, payload.before], ['a', new Date(2026, 11, 31).toISOString(), new Date(2027, 0, 1).toISOString()])
})

test('marks the beginnings of words like the server finds them', () => {
  assert.deepEqual(getSearchTerms('one "two three" - "" "open'), ['one', 'two three', 'open'])
  assert.deepEqual(marked('Release the releases, not prerelease', 'rel'), ['Rel', 'rel'])
  assert.deepEqual(marked('Über Café İstanbul x', 'uber cafe x'), ['Über', 'Café', 'x'])
  assert.deepEqual(marked('👍 party 👍 party', 'party'), ['party', 'party'])
  assert.deepEqual(marked('a <b>.* text', '.*'), [])
})
