import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { loadModules } from './loadModule.mjs'

let expressions, sound, mentions, html, text, media, audit
before(async () => {
  [expressions, sound, mentions, html, text, media, audit] = await loadModules('/src/utils/expressions.ts', '/src/utils/soundFile.ts', '/src/utils/mentions.ts',
    '/src/utils/messageHtml.ts', '/src/utils/messageText.ts', '../server/src/expressions/media.ts', '/src/utils/auditText.ts')
})

const party = { id: 'id-1_x', name: 'party', animated: false }
const dance = { id: 'id2', name: 'Dance_now', animated: true }
const hundred = { id: 'id3', name: '30', animated: false }
const directory = () => mentions.createMentionDirectory([{ id: 'u1', name: 'Anna' }], [], [], [party, dance, hundred])
const names = {
  users: new Map(), roles: new Map(), channels: new Map(),
  emojis: new Map([[party.id, { name: 'party', url: 'http://x/expressions/a.png' }], [dance.id, { name: '"><script>', url: 'http://x/"onerror="alert(1)' }]]),
}
const PARTY = '<:party:id-1_x>'
const DANCE = '<a:Dance_now:id2>'

test('names of emoji become ids, but not in code, addresses, times or behind a backslash', () => {
  const encode = (value) => mentions.encodeMentions(value, directory())
  assert.equal(encode(':party: hi:PARTY::dance_now: @Anna'), `${PARTY} hi${PARTY}${DANCE} <@u1>`)
  assert.equal(encode('**:party:** ||:party:||'), `**${PARTY}** ||${PARTY}||`)
  for (const same of ['`:party:`', '```\n:party:\n```', 'https://x.org/:party:', '10:30:45', '\\:party:', ':unknown:', ': party:', PARTY, DANCE, '<:party:gone>']) assert.equal(encode(same), same)
})

test('editing shows the names of today and stores the same emoji again', () => {
  const decode = (value) => mentions.decodeMentions(value, directory())
  assert.equal(decode(`a ${PARTY}${DANCE} <@u1>`), 'a :party::Dance_now: @Anna')
  assert.equal(decode('<:old_name:id-1_x>'), ':party:')
  assert.equal(decode(`\`${PARTY}\` <:gone:id9>`), `\`${PARTY}\` <:gone:id9>`)
  for (const stored of [`${PARTY}${PARTY}`, `1${PARTY}2`, `<:30:id3>45`, `10<:30:id3>45`, `:${PARTY}:`, `# ${DANCE}\n- ${PARTY}`]) {
    assert.equal(mentions.encodeMentions(decode(stored), directory()), stored, stored)
  }
})

test('emoji are pictures if they exist and names if not', () => {
  const render = (content) => html.renderMessageHtml(content, names)
  assert.match(render(`hi ${PARTY}`), /^hi <img class="msg-emoji" src="http:\/\/x\/expressions\/a\.png" alt=":party:" title=":party:" draggable="false">$/)
  assert.equal(render('<:gone:id9>'), ':gone:')
  assert.equal(render(`\`${PARTY}\``), '<code class="msg-code">&lt;:party:id-1_x&gt;</code>')
  assert.doesNotMatch(render(DANCE), /<script|"onerror/)
  assert.equal(html.renderMessageHtml(PARTY, { ...names, emojis: undefined }), ':party:')
  assert.match(render(`[${PARTY}](https://x.org)`), /<a [^>]+><img/)
  assert.equal(text.toPlainText(`**${PARTY}** <:gone:id9>`, names, { preview: true }), ':party: :gone:')
})

test('only messages of nothing but emoji are large', () => {
  const isLarge = (content) => html.renderMessageHtml(content, names).startsWith('<span class="msg-large">')
  for (const yes of ['😀', '😀 😀\n👍🏽', PARTY, `${PARTY} ❤️`, '👨‍👩‍👧‍👦', '🇩🇪🇫🇷', '1️⃣', '🏴󠁧󠁢󠁥󠁮󠁧󠁿']) assert.equal(isLarge(yes), true, yes)
  for (const no of ['123', '#', 'a 😀', '<:gone:id9>', `**${PARTY}**`, '😀'.repeat(31), '`😀`', '> 😀', '😀 '.repeat(2000)]) assert.equal(isLarge(no), false, no.slice(0, 20))
})

test('what a server says about expressions is checked', () => {
  const entry = { id: 'a', kind: 'emoji', name: 'x', emoji: null, volume: 100, animated: false, url: '/expressions/a-b.png', creator_id: 'u' }
  const read = (change) => expressions.readExpression({ ...entry, ...change }, 'https://chat.example')
  assert.deepEqual(read(), { id: 'a', kind: 'emoji', name: 'x', emoji: null, volume: 100, animated: false, url: 'https://chat.example/expressions/a-b.png', creatorId: 'u' })
  for (const bad of [{ url: 'https://evil.example/a.png' }, { url: '/expressions/a.svg' }, { url: '/expressions/../x.png' }, { url: null }, { id: '"' }, { kind: 'x' }, { name: '' }]) assert.equal(read(bad), null)
  assert.equal(expressions.readExpression(null, ''), null)

  const change = (list, type, payload) => expressions.changeExpressions(list, type, payload, '')
  const list = change([], 'expressions_list', { expressions: [entry, null, { ...entry, id: 'b' }] })
  assert.deepEqual(list.map(({ id }) => id), ['a', 'b'])
  assert.deepEqual(change(list, 'expression_updated', { expression: { ...entry, name: 'new' } }).map(({ name }) => name), ['new', 'x'])
  assert.equal(change(list, 'expression_updated', { expression: { ...entry, id: 'c' } }).length, 3)
  assert.deepEqual(change(list, 'expression_deleted', { id: 'a' }).map(({ id }) => id), ['b'])
  assert.deepEqual(change(list, 'expressions_list', {}), [])
})

test('sounds become files that the server takes', () => {
  const rate = 48_000
  const tone = (seconds) => Float32Array.from({ length: seconds * rate }, (_, index) => Math.sin(index / 20) * 2)
  const check = (file) => media.checkMedia('sound', file)
  const channelsOf = (file) => file[22]
  const short = sound.encodeWav([tone(1), tone(1)], rate, false)
  assert.equal(check(short).extension, 'wav')
  assert.equal(channelsOf(short), 2)
  const long = sound.encodeWav([tone(8), tone(8)], rate, true)
  assert.equal(check(long).extension, 'wav')
  assert.equal(channelsOf(long), 1)
  assert.equal(long.length, 44 + 5 * rate * 2)
  // Cut ends fade out, so that they do not crack.
  assert.ok(Math.abs(new DataView(long.buffer).getInt16(long.length - 2, true)) < 100)
  assert.equal(check(sound.encodeWav([new Float32Array()], rate, false)), 'The sound is empty')
})

test('the audit log has sentences for them', () => {
  const entry = (action) => ({ action, target_type: 'emoji', target_id: 'x', target_name: 'party', details: {} })
  assert.equal(audit.describeAuditAction(entry('emoji.create')), 'created the emoji party')
  assert.equal(audit.describeAuditAction(entry('sticker.update')), 'changed the sticker party')
  assert.equal(audit.describeAuditAction(entry('sound.delete')), 'deleted the sound party')
  assert.deepEqual(audit.describeAuditDetails({ name: { from: 'a', to: 'b' } }), ['Name: a → b'])
})
