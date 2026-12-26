import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import { loadModules } from './loadModule.mjs'
import { receive as receiveOld } from './fixtures/inbox-0.0.14.mjs'

const id = (char) => char.repeat(64)
const [me, friend, other, stranger] = [id('a'), id('b'), id('c'), id('d')]
const ref = id('1')
let changes
before(async () => { [changes] = await loadModules('/src/utils/inboxChanges.ts') })

const letter = () => ({ id: ref, sender: me, members: [me, friend, other], names: {}, text: 'first', time: 1, read: true, delivery: {} })
const permute = (list) => list.length < 2 ? [list] : list.flatMap((entry, index) => permute(list.toSpliced(index, 1)).map((rest) => [entry, ...rest]))
/** Applies packets in this order. The message itself is one of them. */
const play = (packets) => {
  let message = null
  let mark = null
  for (const packet of packets) {
    if (packet === 'message') {
      message ??= letter()
      if (mark) changes.applyMark(message, mark)
      mark = null
      continue
    }
    const change = changes.readChange(JSON.parse(JSON.stringify(packet.content)), packet.id)
    assert.ok(change)
    const target = changes.changeTarget(change, packet.from)
    if (target.sender !== me || target.id !== ref) continue
    if (message) changes.applyChange(message, change, packet.from)
    else changes.applyChange(mark ??= { ...target, text: '', at: 0, by: packet.from }, change, packet.from)
  }
  return message
}
const edit = (text, rev, from, packet) => ({ from, id: id(packet), content: { kind: 'edit', ref, text, rev, time: 5 } })
const react = (emojis, rev, from, packet) => ({ from, id: id(packet), content: { kind: 'react', to: me, ref, emojis, rev } })

test('edits and reactions end the same in every order, also twice', () => {
  const packets = ['message', edit('second', 1, me, '2'), edit('third', 2, me, '3'), react(['👍'], 1, friend, '4'), react(['👍', '🎉'], 2, friend, '5')]
  for (const order of permute(packets)) {
    for (const list of [order, [...order, ...order]]) {
      const result = play(list)
      assert.equal(result.text, 'third')
      assert.equal(result.edited.rev, 2)
      assert.deepEqual(changes.countReactions(result), [{ emoji: '👍', people: [friend] }, { emoji: '🎉', people: [friend] }])
    }
  }
})

test('two devices that edit at the same time agree', () => {
  const texts = permute(['message', edit('left', 1, me, '2'), edit('right', 1, me, '3')]).map((order) => play(order).text)
  assert.deepEqual([...new Set(texts)], ['right'])
})

test('a deleted message stays deleted, whatever else arrives', () => {
  const remove = { from: me, id: id('6'), content: { kind: 'delete', ref } }
  for (const order of permute(['message', edit('late', 9, me, '2'), react(['👍'], 3, friend, '4'), remove])) {
    const result = play([...order, 'message'])
    assert.equal(result.deleted, true)
    assert.equal(result.text, '')
    assert.deepEqual(changes.countReactions(result), [])
  }
})

test('only the writer changes or deletes a message, and only people of the conversation react', () => {
  const packets = [
    'message', edit('forged', 5, friend, '2'), { from: friend, id: id('6'), content: { kind: 'delete', ref } },
    react(['💩'], 1, stranger, '4'), react(['❤️'], 1, other, '5')
  ]
  for (const order of permute(packets)) {
    const result = play(order)
    assert.equal(result.text, 'first')
    assert.equal(result.deleted, undefined)
    assert.deepEqual(changes.countReactions(result), [{ emoji: '❤️', people: [other] }])
  }
})

test('taking a reaction back wins over the older one that comes later', () => {
  const result = play(['message', react([], 2, friend, '4'), react(['👍'], 1, friend, '5')])
  assert.deepEqual(changes.countReactions(result), [])
})

test('a text cannot be emptied, unless something else is in the message', () => {
  assert.equal(play(['message', edit('  ', 1, me, '2')]).text, 'first')
  assert.equal(play([edit('', 1, me, '2'), 'message']).text, 'first')
  const picture = { ...letter(), image: 'data:' }
  assert.equal(changes.applyChange(picture, changes.readChange(edit('', 1, me, '2').content, id('2')), me), true)
  assert.equal(picture.text, '')
})

test('nonsense is not a change', () => {
  const bad = [
    null, 5, {}, { kind: 'edit' }, { kind: 'edit', ref, text: 5, rev: 1 }, { kind: 'edit', ref, text: 'x', rev: -1 }, { kind: 'edit', ref, text: 'x', rev: 1.5 },
    { kind: 'edit', ref, text: 'x', rev: 1e12 }, { kind: 'edit', ref, text: 'x'.repeat(4001), rev: 1 }, { kind: 'delete', ref: 'x' },
    { kind: 'react', to: me, ref, emojis: ['<img>'], rev: 1 }, { kind: 'react', to: me, ref, emojis: ['abc'], rev: 1 }, { kind: 'react', to: me, ref, emojis: ['1'], rev: 1 },
    { kind: 'react', to: me, ref, emojis: Array(21).fill('👍'), rev: 1 }, { kind: 'react', to: 'x', ref, emojis: [], rev: 1 }, { kind: 'react', to: me, ref, emojis: '👍', rev: 1 },
    { kind: 'whatever', ref, rev: 1 }
  ]
  for (const content of bad) assert.equal(changes.readChange(content, id('2')), null, JSON.stringify(content)?.slice(0, 60))
  for (const emoji of ['👍', '❤️', '👨‍👩‍👧‍👦', '🇩🇪', '1️⃣', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '👋🏽']) assert.ok(changes.isEmoji(emoji), emoji)
})

test('version 0.0.14 ignores every change', () => {
  const history = new Map([[`${friend}:${ref}`, {}]])
  const contents = [edit('x', 1, me, '2').content, { kind: 'delete', ref }, react(['👍'], 1, me, '2').content, { kind: 'got', ref },
    { kind: 'call', to: friend, ref, event: 'accept', secret: 's' }, ...changes.packPeople({ [other]: { blocked: true, verified: false, rev: 1, id: id('2') } })]
  for (const content of contents) assert.equal(receiveOld(content, me, friend, history).result, 'ignored', content.kind)
})

test('decisions about people reach the other devices in any order', () => {
  const older = { person: friend, blocked: true, verified: false, rev: 1, id: id('2') }
  const newer = { person: friend, blocked: false, verified: true, rev: 2, id: id('3') }
  for (const order of permute([older, newer, older])) {
    const people = {}
    for (const entry of changes.readPeople({ people: order })) changes.applyPerson(people, entry)
    assert.deepEqual(people[friend], { blocked: false, verified: true, rev: 2, id: id('3') })
  }
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [String(index).padStart(64, '0'), { blocked: true, verified: false, rev: 1, id: id('2') }]))
  const packed = changes.packPeople(many)
  assert.equal(packed.flatMap((content) => changes.readPeople(content)).length, 200)
  assert.ok(packed.every((content) => JSON.stringify(content).length < 15_800))
  assert.deepEqual(changes.readPeople({ people: [{ person: 'x', rev: 1, id: id('2') }, null, 5] }), [])
})
