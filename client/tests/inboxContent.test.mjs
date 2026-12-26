import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import { loadModules } from './loadModule.mjs'
import { receive as receiveOld } from './fixtures/inbox-0.0.14.mjs'

const id = (char) => char.repeat(64)
const [me, friend] = [id('a'), id('b')]
const members = [me, friend]
const image = `data:image/webp;base64,${'A'.repeat(12_000)}`
const file = {
  name: 'report.pdf', size: 2_000_000, key: `${'k'.repeat(43)}=`, hash: id('c'), expires: 2_000_000_000_000,
  places: [{ server: 'server-1', name: id('d') }]
}
const call = { room: id('e'), server: 'server-1', secret: `${'s'.repeat(43)}=`, video: false }
let content
before(async () => { [content] = await loadModules('/src/utils/inboxContent.ts') })

/** What arrives goes through JSON. */
const overTheWire = (written) => JSON.parse(JSON.stringify(content.packText(written, members, 1000)))

test('everything that is written can be shown by version 0.0.14 and is complete in this one', () => {
  const texts = ['Hello', 'x'.repeat(1500), 'x'.repeat(1501), 'x'.repeat(4000), '👍'.repeat(2000), `${'a'.repeat(1433)}👍${'b'.repeat(200)}`, 'line\n'.repeat(700)]
  const cases = [
    ...texts.map((text) => ({ text })),
    { text: '', image }, { text: 'c'.repeat(350), image }, { text: 'c'.repeat(351), image }, { text: '👍'.repeat(400), image },
    { text: '', file }, { text: 'Look at this', file }, { text: 'y'.repeat(4000), file }, { text: '', file, image }, { text: 'z'.repeat(500), file, image },
    { text: '', file: { ...file, name: `${'n'.repeat(196)}.txt` } }, { text: '', call }, { text: 'answer', reply: { sender: friend, id: id('f') } }
  ]
  for (const written of cases) {
    assert.equal(content.findProblem(written, members), '')
    const wire = overTheWire(written)
    const old = receiveOld(wire, me, friend)
    assert.equal(old.result, 'shown', JSON.stringify(written).slice(0, 80))
    assert.ok(old.text.trim() || old.image, 'something to see')
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(old.text), 'no half emojis')
    const back = content.unpackText(wire)
    for (const key of ['text', 'image', 'file', 'call', 'reply']) assert.deepEqual(back[key], written[key], key)
  }
})

test('older versions read what they are missing', () => {
  const text = (written) => overTheWire(written).text
  assert.match(text({ text: 'x'.repeat(2000) }), /^x+…\n\n\[This message is longer\. Update/)
  assert.match(text({ text: 'Hi', file }), /^Hi\n\n📎 report\.pdf \(1\.9 MB\)\. Update/)
  assert.match(text({ text: '', call }), /^📞 Call\. Update/)
  assert.equal(text({ text: 'Hi', file, image }), 'Hi')
})

test('messages of version 0.0.14 stay what they are', () => {
  assert.deepEqual(content.unpackText({ kind: 'text', members, text: 'Hello', time: 1 }),
    { text: 'Hello', image: undefined, file: undefined, call: undefined, reply: undefined, edited: undefined })
  assert.equal(content.unpackText({ kind: 'text', members, text: '  ', time: 1 }), null)
  assert.equal(content.unpackText({ kind: 'text', members, text: 'x', image: 'data:text/html;base64,AAAA' }), null)
})

test('nonsense in the new parts leaves the text for older versions', () => {
  const wire = overTheWire({ text: 'Hi', file })
  const broken = [
    { cut: -1 }, { cut: 99999 }, { cut: '2' }, { cut: 2, rest: 5 }, { cut: 2, rest: 'x'.repeat(4000) },
    { file: { ...file, size: -1 } }, { file: { ...file, size: 1e12 } }, { file: { ...file, key: 'short' } }, { file: { ...file, hash: 'x' } }, { file: { ...file, places: [] } },
    { file: { ...file, places: [{ server: 's', name: '../../etc' }] } }, { file: { ...file, expires: 'soon' } }, { file: 'text' }, { file: null }
  ]
  for (const change of broken) assert.ok(content.unpackText({ ...wire, ...change }).text.trim(), JSON.stringify(change).slice(0, 60))
  for (const value of [null, 5, {}, { sender: me }, { sender: me, id: 'x' }]) assert.equal(content.unpackText({ ...wire, reply: value }).reply, undefined)
  assert.equal(content.unpackText({ ...overTheWire({ text: '', call }), call: { ...call, secret: 1 } }).call, undefined)
  // An empty text with nothing else falls back too.
  assert.match(content.unpackText({ ...wire, file: undefined, cut: 0 }).text, /report/)
})

test('names of files cannot lead anywhere', () => {
  const clean = content.cleanFileName
  assert.equal(clean('..\\..\\windows/system.ini'), '_.._windows_system.ini')
  assert.equal(clean('invoice\u202Efdp.exe'), 'invoicefdp.exe')
  assert.equal(clean('\u0000\n'), 'file')
  assert.equal(clean(`${'a'.repeat(400)}.tar`).length, 200)
  assert.ok(clean(`${'a'.repeat(400)}.tar`).endsWith('.tar'))
  assert.equal(clean('Ünïcode 図.png'), 'Ünïcode 図.png')
})

test('what does not fit a packet is refused before it is sent', () => {
  assert.equal(content.findProblem({ text: 'x'.repeat(4001) }, members), 'long')
  assert.equal(content.findProblem({ text: '' }, members), 'empty')
  assert.equal(content.findProblem({ text: '図'.repeat(4000), image }, members), 'long')
  assert.equal(content.findProblem({ text: '図'.repeat(4000) }, members), '')
})
