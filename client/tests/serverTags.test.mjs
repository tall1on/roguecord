import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { loadModules } from './loadModule.mjs'

let tags
before(async () => { [tags] = await loadModules('/src/utils/serverTags.ts') })

const BASE = 'https://fun.example:1337'
const card = (extra) => tags.readServerCard({ id: 's', name: 'Fun', tag: { text: 'FUN', emoji: null }, ...extra }, BASE)

test('what other servers send as a tag is cut and checked', () => {
  assert.deepEqual(tags.readTagLook({ text: ' FUNNY ', emoji: '🎉' }), { text: 'FUNN', emoji: '🎉' })
  assert.deepEqual(tags.readTagLook({ text: '😀😀😀😀😀' }), { text: '😀😀😀😀', emoji: null })
  for (const wrong of [null, 'FUN', [], {}, { text: '' }, { text: 5 }]) assert.equal(tags.readTagLook(wrong), null)
  assert.deepEqual(tags.readWornTag({ text: 'FUN', server_id: 's', address: 'wss://fun.example' }), { text: 'FUN', emoji: null, serverId: 's', address: 'wss://fun.example' })
  assert.equal(tags.readWornTag({ text: 'FUN', server_id: 's', address: 'javascript:alert(1)' }).address, null)
  assert.equal(tags.readWornTag({ text: 'FUN' }), null)
})

test('the same server is recognized in every way to write it', () => {
  for (const other of ['fun.example', 'FUN.example:1337', 'wss://fun.example:1337/', ' wss://fun.example ']) assert.ok(tags.isSameAddress('wss://fun.example:1337', other), other)
  for (const other of ['ws://fun.example:1337', 'wss://fun.example:443', 'fun.example.org', '']) assert.ok(!tags.isSameAddress('wss://fun.example:1337', other), other)
})

test('addresses are shown so that lookalikes stand out', () => {
  assert.equal(tags.showAddress('wss://fun.example:1337'), 'fun.example:1337')
  assert.match(tags.showAddress('wss://fün.example:1337'), /^xn--/)
  assert.deepEqual(['ws://localhost:1337', 'ws://127.0.0.1:1337', 'wss://fun.example'].map(tags.isLocalAddress), [true, true, false])
})

test('a card only has pictures of its own server, and no surprises', () => {
  assert.equal(card({ icon: '/server-icons/a.png?v=1' }).icon, `${BASE}/server-icons/a.png?v=1`)
  for (const icon of ['https://tracker.example/x.png', '//tracker.example/x.png', '/\\tracker.example/x.png', 'data:image/png;base64,AA', 5, null]) assert.equal(card({ icon }).icon, null, String(icon))
  assert.deepEqual(card({ members: -1, online: 'many', join: 'maybe', invite: '<x>', description: 'x'.repeat(999) }), {
    id: 's', name: 'Fun', tag: { text: 'FUN', emoji: null }, icon: null, members: 0, online: 0, join: 'open', invite: null, description: 'x'.repeat(300)
  })
  assert.equal(card({ join: 'invite', invite: 'ABCD23456789' }).invite, 'ABCD23456789')
  for (const wrong of [null, [], { name: 'Fun' }, { tag: { text: 'A' } }]) assert.equal(tags.readServerCard(wrong, BASE), null)
})

test('asking a server says what went wrong in words', async (context) => {
  const answer = (value) => context.mock.method(globalThis, 'fetch', async () => { if (value instanceof Error) throw value; return value })
  answer(Response.json({ id: 's', name: 'Fun', tag: { text: 'FUN' } }))
  assert.equal((await tags.loadServerCard('wss://fun.example')).name, 'Fun')
  assert.equal(fetch.mock.calls[0].arguments[0], `${BASE}/api/tag`)
  answer(new Response('Not found', { status: 404 }))
  await assert.rejects(tags.loadServerCard('wss://fun.example'), /does not have this tag/)
  answer(new TypeError('Failed to fetch'))
  await assert.rejects(tags.loadServerCard('wss://fun.example'), /cannot be reached/)
  answer(new Response('<html>'))
  await assert.rejects(tags.loadServerCard('wss://fun.example'), /no useful answer/)
  answer(new Response('x'.repeat(100_000)))
  await assert.rejects(tags.loadServerCard('wss://fun.example'), /no useful answer/)
})
