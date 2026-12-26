import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { loadModules } from './loadModule.mjs'

let core, view, slash, audit, origins
before(async () => {
  [core, view, slash, audit, origins] = await loadModules(
    '/src/utils/wsMessageCore.ts', '/src/utils/chatViewCore.ts', '/src/utils/slashCommands.ts', '/src/utils/auditText.ts', '/src/utils/messageOrigins.ts')
})

const context = { currentUserId: 'me', activeConnectionId: 'a', savedConnections: [{ id: 'a', address: 'wss://chat.example:1337' }], origin: 'https://app.example' }
const SERVER = 'https://chat.example:1337'
const message = (extra) => ({
  id: 'm', channel_id: 'c', user_id: 'w', content: '', created_at: '2026-01-02 03:04:05', reactions: [],
  user: { id: 'w', username: 'Webhook', role: 'system', avatar_url: null, created_at: '' }, ...extra
})
const normalize = (extra) => core.normalizeIncomingMessage(message(extra), undefined, context)
const names = { users: new Map([['u1', { name: 'Anna', color: null }]]), roles: new Map(), channels: new Map() }
const show = (extra, now = Date.parse('2026-01-02T12:00:00Z')) => view.buildMessageViewEntries({
  channelId: 'c', messages: [view.toChatViewMessage(normalize(extra))], now, embedParentHost: 'app.example', currentUserId: 'me', currentUserRoleIds: [],
  roleContext: view.createChatViewRoleContext([]), mentionNames: names
}).at(-1)

test('a webhook shows its own name and picture, always with the badge', () => {
  const webhook = { id: 'h', name: 'Anna', avatar_url: '/remote-pictures/x/y' }
  const entry = show({ webhook })
  assert.deepEqual([entry.authorUsername, entry.authorBadge, entry.authorAvatarUrl], ['Anna', 'WEBHOOK', `${SERVER}/remote-pictures/x/y`])
  assert.equal(origins.nameWithBadge(normalize({ webhook }).user), 'Anna [WEBHOOK]')
  assert.equal(show({ user: { id: 'b', username: 'Anna', role: 'user', is_bot: 1 } }).authorBadge, 'BOT')
  assert.equal(show({ user: { id: 'b', username: 'Feed', role: 'bot' } }).authorBadge, 'BOT')
  assert.equal(show({ user: { id: 'b', username: 'Anna', role: 'user', is_bot: 0 } }).authorBadge, null)
  // Pictures from elsewhere would tell strangers who reads.
  for (const avatar_url of ['https://evil.example/x.png', '//evil.example/x.png', '/\\evil.example', 'javascript:alert(1)', 5, null]) {
    assert.equal(normalize({ webhook: { ...webhook, avatar_url } }).user.avatar_url, null)
  }
  const twice = core.normalizeIncomingMessage(normalize({ webhook }), undefined, context)
  assert.equal(twice.user.avatar_url, `${SERVER}/remote-pictures/x/y`)
  assert.equal('rich_embeds' in normalize({}), false)
})

test('a reply names the webhook or bot, and quotes a card', () => {
  const reply_to_message = { id: 'o', channel_id: 'c', user_id: 'w', content: '', created_at: '2026-01-02 03:04:05', user: message().user }
  const webhook = show({ reply_to_message, reply_origin: { webhook: { id: 'h', name: 'CI', avatar_url: null }, text: '**Build** failed\nfor <@u1>' } })
  assert.deepEqual(webhook.reply, { authorName: 'CI', authorBadge: 'WEBHOOK', previewText: 'Build failed for @Anna' })
  assert.equal(show({ reply_to_message: { ...reply_to_message, content: 'text' }, reply_origin: { is_bot: true, text: 'card' } }).reply.previewText, 'text')
  assert.equal(show({ reply_to_message, reply_origin: { is_bot: true } }).reply.authorBadge, 'BOT')
})

test('cards are shown without letting anything out of their text', () => {
  const evil = '<img src=x onerror=alert(1)>'
  const { richEmbeds: [card], embedPreview, contentHtml } = show({ rich_embeds: [{
    title: `${evil}"`, url: 'https://example.com/?a="b"', description: `**bold** ${evil} <@u1>`, color: 0x00ff00, author: { name: evil, url: 'javascript:alert(1)', icon: '/remote-pictures/a/b' },
    fields: [{ name: evil, value: '`x`', inline: true }, { name: 'n', value: evil }], image: 'https://evil.example/x.png', footer: { text: evil }, timestamp: '2026-01-02T03:04:05Z'
  }] })
  assert.equal(contentHtml, null)
  for (const html of [card.titleHtml, card.descriptionHtml, card.authorHtml, ...card.fields.flatMap(({ nameHtml, valueHtml }) => [nameHtml, valueHtml])]) assert.doesNotMatch(html, /<img|onerror=alert\(1\)>/)
  assert.match(card.titleHtml, /^<a href="https:\/\/example\.com\/\?a=%22b%22" [^>]*data-masked>&lt;img/)
  assert.doesNotMatch(card.authorHtml, /<a/)
  assert.match(card.descriptionHtml, /<strong>bold<\/strong>.*@Anna/)
  assert.deepEqual([card.color, card.image, card.authorIcon, card.fields.map(({ inline }) => inline)], ['#00ff00', null, `${SERVER}/remote-pictures/a/b`, [true, false]])
  assert.match(card.time, /^Today, /)
  assert.ok(embedPreview.includes('bold') && !embedPreview.includes('**') && !embedPreview.includes('\n'))
})

test('a card can show a file of its message, which then has no place of its own', () => {
  const file = (id, original_name) => ({ id, original_name, mime_type: 'image/png', size_bytes: 1, url: `/files/${id}` })
  const entry = show({ attachments: [file('1', 'chart.png'), file('2', 'other.png')], rich_embeds: [{ title: 'x', image: 'attachment://chart.png', thumbnail: 'attachment://missing.png' }] })
  assert.deepEqual([entry.richEmbeds[0].image, entry.richEmbeds[0].thumbnail], [`${SERVER}/files/1`, null])
  assert.deepEqual(entry.attachments.map(({ id }) => id), ['2'])
})

test('nonsense instead of cards breaks nothing', () => {
  for (const rich_embeds of [5, 'x', {}, [null, 5, 'x'], [{ fields: 'x', author: 5, footer: [], color: 'red', timestamp: 'soon', title: {} }]]) assert.ok(show({ rich_embeds }))
  assert.equal(show({ rich_embeds: [{ title: 'x', timestamp: 'soon' }] }).richEmbeds[0].time, null)
})

test('an answer says which command it belongs to', () => {
  assert.deepEqual(show({ command: { name: 'ping', user_id: 'u1' } }).command, { name: 'ping', userName: 'Anna' })
  assert.equal(show({ command: { name: 'ping', user_id: 'gone' } }).command.userName, 'A former member')
})

test('commands complete only at the start of a message', () => {
  const find = (text, cursor = text.length) => slash.findCommandTrigger(text, cursor)
  assert.deepEqual(find('/'), { sign: '/', query: '', start: 0 })
  assert.equal(find('/dep').query, 'dep')
  assert.equal(find('/deploy now', 4).query, 'dep')
  for (const text of ['', 'x', ' /dep', 'a /dep', '/dep loy', '//', '/a/b', '\n/dep', '/home/user']) assert.equal(find(text), null, text)
  const used = []
  const [candidate] = slash.toCommandCandidates([{ bot_id: 'b', name: 'dep', description: 'Deploys', options: [], online: false }], () => 'Bot', (command) => used.push(command.name))
  assert.deepEqual([candidate.name, candidate.detail], ['dep', 'Deploys · Bot (offline)'])
  candidate.run()
  assert.deepEqual(used, ['dep'])
})

test('the fields of a command become values', () => {
  const options = ['string', 'integer', 'number', 'boolean', 'user'].map((type) => ({ name: type, type, description: '', required: false }))
  assert.deepEqual(slash.readCommandValues(options, { string: ' a ', integer: '5', number: '1.5', boolean: 'false', user: 'u1', other: 'x' }), { string: 'a', integer: 5, number: 1.5, boolean: false, user: 'u1' })
  assert.deepEqual(slash.readCommandValues(options, { string: '  ', integer: '' }), {})
})

test('the audit log has sentences for webhooks and bots', () => {
  const say = (action) => audit.describeAuditAction({ action, target_type: 'webhook', target_id: 'x', target_name: 'CI', details: {} })
  assert.deepEqual(['webhook.create', 'webhook.token', 'bot.create', 'bot.delete'].map(say),
    ['created the webhook CI', 'made a new address for the webhook CI', 'created the bot CI', 'deleted the bot CI'])
})
