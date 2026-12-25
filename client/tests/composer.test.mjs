import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, test } from 'node:test'
import { loadModules } from './loadModule.mjs'

let mentions, suggestions, formatting, emojis, chatView
before(async () => {
  [mentions, suggestions, formatting, emojis, chatView] = await loadModules(
    '/src/utils/mentions.ts', '/src/utils/composerSuggestions.ts', '/src/utils/textFormatting.ts', '/src/utils/emojiSearch.ts', '/src/utils/chatViewCore.ts')
})

const directory = () => mentions.createMentionDirectory(
  [{ id: 'u1', name: 'Anna' }, { id: 'u2', name: 'Anna Smith' }, { id: 'aaaa-1', name: 'Ben' }, { id: 'bbbb-2', name: 'ben' }, { id: 'u5', name: '*star*_x' },
    { id: 'u6', name: 'everyone' }, { id: 'u7', name: 'Jörg (EU)' }, { id: 'cccc1-1', name: 'Twin' }, { id: 'cccc2-2', name: 'Twin' }, { id: 'u8', name: ' ' }],
  [{ id: 'r1', name: 'Crew' }, { id: 'r2', name: 'anna smith jr' }],
  [{ id: 'c1', name: 'general' }, { id: 'c2', name: 'off topic' }])

test('names become ids, the longest name first', () => {
  const encode = (text) => mentions.encodeMentions(text, directory())
  assert.equal(encode('hi @Anna, @anna smith and @Anna Smith Jr!'), 'hi <@u1>, <@u2> and <@&r2>!')
  assert.equal(encode('@Crew in #general and #off topic.'), '<@&r1> in <#c1> and <#c2>.')
  assert.equal(encode('(@Jörg (EU))'), '(<@u7>)')
  assert.equal(encode('**@Anna** ||@Anna||'), '**<@u1>** ||<@u1>||')
  for (const text of ['@Annabel', 'mail@Anna', '@everyone', '@here', '@Ben', '@Twin', '@nobody', '#generals', '##general', '`@Anna`', '```\n@Anna\n```', '\\@Anna', 'https://a.example/@Anna', 'https://a.example/#general', '<https://a.example/@Anna>', '<@u1>', '@ Anna', '@']) {
    assert.equal(encode(text), text)
  }
})

test('members with the same name are told apart by their id', () => {
  const { labels } = directory()
  assert.deepEqual([labels.get('<@aaaa-1>'), labels.get('<@bbbb-2>'), labels.get('<@u6>')], ['@Ben#aaaa', '@ben#bbbb', '@everyone#u6'])
  assert.deepEqual([labels.get('<@cccc1-1>'), labels.get('<@cccc2-2>')], ['@Twin#cccc', '@Twin#cccc2-2'])
  assert.equal(mentions.encodeMentions('@Ben#aaaa @BEN#BBBB', directory()), '<@aaaa-1> <@bbbb-2>')
})

test('ids become names again, and sending that gives the same text', () => {
  const decode = (text) => mentions.decodeMentions(text, directory())
  assert.equal(decode('hi <@u1> and <@&r1> in <#c2>'), 'hi @Anna and @Crew in #off topic')
  assert.equal(decode('<@gone> `<@u1>` \\<@u1> <#gone>'), '<@gone> `<@u1>` \\<@u1> <#gone>')
  // "@Anna Smith" would be somebody else.
  assert.equal(decode('<@u1> Smith and <@u1>'), '<@u1> Smith and @Anna')
  for (const text of ['<@u1><@u2>', '<@u1>bel', '**<@u5>** *<@u5>*', '<@u6> @everyone', 'x<@u1>', '<@u7>)', '<@u1> Smith <@u2> jr', '#<#c1>', '`a` <@u1> `<@u2>', '```\n<@u1>', '> <@u1>\n- <#c1>', 'https://a.example/<@u1>', '[<@u1>](https://a.example)']) {
    assert.equal(mentions.encodeMentions(decode(text), directory()), text, `${text} as ${decode(text)}`)
  }
})

test('long texts are converted fast enough to do it on every key', () => {
  const users = Array.from({ length: 5000 }, (_, index) => ({ id: `u${index}`, name: `Member ${index}` }))
  const large = mentions.createMentionDirectory(users, [], [])
  const text = '@Member 4999 @nobody # '.repeat(180)
  const start = performance.now()
  mentions.encodeMentions(text, large)
  assert.ok(performance.now() - start < 100)
  const hostile = performance.now()
  mentions.encodeMentions('@'.repeat(100_000), large)
  mentions.encodeMentions(`https://${'@a#a'.repeat(5_000)}`, large)
  mentions.encodeMentions('@M '.repeat(30_000), large)
  assert.ok(performance.now() - hostile < 3000)
})

test('completion starts after a sign, but not in words, code or addresses', () => {
  const find = (text) => suggestions.findSuggestionTrigger(text, text.length)
  assert.deepEqual(find('hi @an'), { sign: '@', query: 'an', start: 3 })
  assert.deepEqual(find('@'), { sign: '@', query: '', start: 0 })
  assert.deepEqual(find('@anna sm'), { sign: '@', query: 'anna sm', start: 0 })
  assert.deepEqual(find('(#gen'), { sign: '#', query: 'gen', start: 1 })
  assert.deepEqual(find('a\n:smi'), { sign: ':', query: 'smi', start: 2 })
  for (const text of ['', 'hi', 'mail@an', '# ', '#a\n', ':s', '10:30', 'https://a', '`@an', '```\n@an', 'x:smile', '@ a', `@${'a'.repeat(60)}`]) assert.equal(find(text), null, text)
  assert.deepEqual(find('`a` @an'), { sign: '@', query: 'an', start: 4 })
  assert.deepEqual(suggestions.findSuggestionTrigger('@anna', 3), { sign: '@', query: 'an', start: 0 })
})

test('suggestions are ranked by how well they fit and who is here', () => {
  const list = ['Joanna', 'Anna', 'Big Anna', 'annabel', 'Zoe'].map((name) => ({ key: name, name, insert: `@${name}`, kind: 'user', online: name !== 'annabel' }))
  assert.deepEqual(suggestions.rankSuggestions(list, 'ANNA').map(({ name }) => name), ['Anna', 'annabel', 'Big Anna', 'Joanna'])
  assert.deepEqual(suggestions.rankSuggestions(list, '', 3).map(({ name }) => name), ['Anna', 'Big Anna', 'Joanna'])
  assert.deepEqual(suggestions.rankSuggestions(list, 'anna  '), [])
})

test('the list of emojis has unique names and finds the usual ones', () => {
  const all = emojis.parseEmojiNames(readFileSync(new URL('../src/assets/emojiNames.txt', import.meta.url), 'utf8'))
  assert.ok(all.length > 1500)
  const names = all.flatMap((entry) => entry.names)
  assert.equal(new Set(names).size, names.length)
  assert.ok(names.every((name) => /^[\w+-]+$/.test(name)))
  const first = (query) => emojis.findEmojis(all, query, 1)[0]
  assert.equal(first('heart').emoji, '❤️')
  assert.equal(first('+1').emoji, '👍')
  assert.equal(first('Thumbsup').emoji, '👍')
  assert.deepEqual([first('thumbsup').names[0], first('joy').emoji, first('germany').emoji], ['thumbsup', '😂', '🇩🇪'])
  assert.deepEqual(emojis.findEmojis(all, 'zzzz', 5), [])
})

test('shortcuts put marks around the selection and take them away', () => {
  const press = (text, mark) => {
    const start = text.indexOf('[')
    const value = text.replace(/[[\]]/g, '')
    const change = formatting.toggleMark(value, { start, end: text.indexOf(']') - 1 }, mark)
    const result = value.slice(0, change.start) + change.text + value.slice(change.end)
    return `${result.slice(0, change.selection.start)}[${result.slice(change.selection.start, change.selection.end)}]${result.slice(change.selection.end)}`
  }
  assert.equal(press('a [b] c', '**'), 'a **[b]** c')
  assert.equal(press('a **[b]** c', '**'), 'a [b] c')
  assert.equal(press('a [**b**] c', '**'), 'a [b] c')
  assert.equal(press('a **[b]** c', '*'), 'a ***[b]*** c')
  assert.equal(press('a ***[b]*** c', '*'), 'a **[b]** c')
  assert.equal(press('a [b ]c', '__'), 'a __[b]__ c')
  assert.equal(press('a []', '**'), 'a **[]**')
  assert.equal(press('a **[]**', '**'), 'a []')
})

test('messages for me are marked, and replies show names', () => {
  const view = (message, me) => chatView.buildMessageViewEntries({
    channelId: 'c', messages: [chatView.toChatViewMessage({ id: 'm', channel_id: 'c', created_at: '2026-01-01 10:00:00', ...message })], now: 0, embedParentHost: '',
    currentUserId: me?.id ?? null, currentUserRoleIds: me?.role_ids ?? [], roleContext: chatView.createChatViewRoleContext([]),
    mentionNames: { users: new Map([['u1', { name: 'Anna', color: null }]]), roles: new Map(), channels: new Map() },
  })[1]
  const mentionsOf = (users, roles = [], everyone = false) => ({ content: 'x', mentions: { users, roles, everyone } })
  assert.equal(view(mentionsOf(['u1']), { id: 'u1' }).mentionsMe, true)
  assert.equal(view(mentionsOf(['u1']), { id: 'u2' }).mentionsMe, false)
  assert.equal(view(mentionsOf([], ['r']), { id: 'u2', role_ids: ['r'] }).mentionsMe, true)
  assert.equal(view(mentionsOf([], [], true), { id: 'u2' }).mentionsMe, true)
  assert.equal(view(mentionsOf([], [], true), null).mentionsMe, false)
  assert.equal(view({ content: 'x' }, { id: 'u1' }).mentionsMe, false)
  const { reply } = view({ content: 'x', reply_to_message: { content: '**hi** <@u1>\n||secret||', user: null } })
  assert.equal(reply.previewText, 'hi @Anna (spoiler)')
  assert.equal(view({ content: 'x', reply_to_message: { content: '', attachments: [{ id: 'a', original_name: 'a', size_bytes: 1, mime_type: null, url: null }] } }).reply.previewText, '1 attachment')
})
