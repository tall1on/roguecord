import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import { computed, ref } from 'vue'
import { loadModules } from './loadModule.mjs'

let useThreads, useMessages, buildChannelListView, core, rules
before(async () => {
  [{ useThreads }, { useMessages }, { buildChannelListView }, core, rules] = await loadModules(
    '/src/stores/chat/threads.ts', '/src/stores/chat/messages.ts', '/src/utils/channelListCore.ts', '/src/utils/threadListCore.ts', '/src/utils/channelRules.ts')
})

const thread = (id, extra = {}) => ({
  id, parent_id: 'text', name: id, creator_id: 'me', starter_message_id: null, created_at: 1, last_activity_at: 1, message_count: 1,
  archived: false, auto_archive_minutes: 60, locked: false, pinned: false, tag_ids: [], ...extra
})
const channel = (id, type = 'text', extra = {}) => ({ id, name: id, type, category_id: null, position: 0, ...extra })
const pause = () => new Promise((resolve) => setTimeout(resolve, 5))

function setup({ rights = ['view_channel', 'send_messages_in_threads'], answer = () => null } = {}) {
  const serverChannels = ref([channel('text', 'text', { slowmode_seconds: 5 }), channel('other')])
  const events = []
  const requests = []
  const store = useThreads({
    serverChannels,
    canInServerChannel: (id, permission) => id === 'text' && rights.includes(permission),
    request: async (type, payload, matcher) => {
      requests.push({ type, ...payload })
      const message = answer(type, payload)
      if (message instanceof Error) throw message
      store.handlers[message.type]?.(message.payload, false)
      return matcher(message)
    },
    onUnread: (id) => events.push(`unread ${id}`), onRead: (id) => events.push(`read ${id}`),
    onGone: (ids, parentId) => events.push(`gone ${ids} of ${parentId}`),
    onChanged: () => {}, onDeleted: (id) => events.push(`deleted ${id}`)
  })
  const names = () => store.threadChannels.value.map(({ id }) => id)
  return { store, serverChannels, events, requests, names }
}

test('threads are only there while their channel is', () => {
  const { store, serverChannels, events, names } = setup()
  store.applyThreadList({ threads: [thread('a'), thread('b', { parent_id: 'other' })] })
  assert.deepEqual(names(), ['a', 'b'])
  assert.deepEqual([store.threadChannels.value[0].slowmode_seconds, store.threadChannels.value[0].parent_id], [5, 'text'])
  serverChannels.value = serverChannels.value.filter(({ id }) => id !== 'text')
  assert.deepEqual(names(), ['b'], 'at once, without anything being called')
  store.forgetThreadsOf('text')
  assert.deepEqual(events, ['gone a of text'])
  assert.equal(store.followedThreadIds.value.has('a'), false)
  store.handlers.thread_deleted({ thread_id: 'b', parent_id: 'other' })
  assert.deepEqual([names(), events.slice(1)], [[], ['gone b of other', 'deleted b']])
})

test('new messages in threads do not renew the list of channels', () => {
  const { store } = setup()
  store.applyThreadList({ threads: [thread('a')] })
  const before = store.threadChannels.value
  store.handlers.thread_updated({ thread: thread('a', { message_count: 9, last_activity_at: 99 }) })
  assert.equal(store.threads.value.get('a').message_count, 9)
  assert.equal(store.threadChannels.value, before)
  store.handlers.thread_updated({ thread: thread('a', { name: 'new' }) })
  assert.equal(store.threadChannels.value[0].name, 'new')
  store.handlers.thread_updated({ thread: thread('unknown') })
  assert.equal(store.threads.value.size, 1, 'the threads of others are not collected')
})

test('rights in a thread come from its channel', () => {
  const all = ['view_channel', 'send_messages_in_threads', 'attach_files', 'manage_channels']
  const { store } = setup({ rights: all })
  store.applyThreadList({ threads: [thread('a'), thread('locked', { locked: true }), thread('hidden', { parent_id: 'other' })] })
  assert.equal(store.canInChannel('a', 'send_messages'), true)
  assert.equal(store.canInChannel('text', 'send_messages'), false, 'writing in threads says nothing about the channel')
  assert.equal(store.canInChannel('a', 'manage_channels'), false)
  assert.equal(store.canInChannel('hidden', 'view_channel'), false)
  assert.deepEqual(['view_channel', 'send_messages', 'attach_files'].map((key) => store.canInChannel('locked', key)), [true, false, false])
  all.push('manage_threads')
  assert.equal(store.canInChannel('locked', 'send_messages'), true)
})

test('following decides what is listed', () => {
  const { store, events } = setup()
  store.applyThreadList({ threads: [] })
  store.handlers.thread_followed({ thread: thread('a'), following: true })
  assert.equal(store.followedThreadIds.value.has('a'), true)
  store.handlers.thread_followed({ thread: thread('a'), following: false })
  assert.deepEqual([store.followedThreadIds.value.has('a'), events], [false, ['read a']])
  store.handlers.followed_threads({ threads: [thread('b'), thread('c')], unreadStates: [{ channel_id: 'b', unread: 1 }, { channel_id: 'c', unread: 0 }] })
  assert.deepEqual([[...store.followedThreadIds.value], events.at(-1)], [['b', 'c'], 'unread b'])
  store.handlers.threads_page({ threads: [thread('b'), thread('c'), thread('d')], following: ['c'] })
  assert.deepEqual([[...store.followedThreadIds.value], store.threads.value.has('d')], [['c'], false], 'also corrected by another device')
})

test('names of linked threads are asked for once and together', async () => {
  const { store, requests, names } = setup({ answer: (type, { request_id, ids }) => ({ type: 'thread_names', payload: { request_id, threads: ids.filter((id) => id !== 'gone').map((id) => thread(id)) } }) })
  store.askForThread('a')
  await pause()
  assert.deepEqual(requests, [], 'older servers have no threads')
  store.applyThreadList({ threads: [] })
  for (const id of ['a', 'b', 'gone', 'a']) store.askForThread(id)
  await pause()
  assert.deepEqual(requests.map(({ ids }) => ids), [['a', 'b', 'gone']])
  store.askForThread('gone')
  await pause()
  assert.equal(requests.length, 1)
  assert.deepEqual(names(), ['a', 'b'])
})

test('after a reconnect, known threads are checked', async () => {
  const { store, events, names } = setup({ answer: (type, { request_id, ids }) => ({ type: 'thread_names', payload: { request_id, threads: ids.filter((id) => id === 'kept').map((id) => thread(id, { name: 'renamed' })) } }) })
  store.applyThreadList({ threads: [thread('followed')] })
  store.rememberThreads([thread('kept'), thread('deleted')])
  store.applyThreadList({ threads: [thread('followed')] })
  await pause()
  assert.deepEqual([names().sort(), events, store.threads.value.get('kept').name], [['followed', 'kept'], ['gone deleted of text'], 'renamed'])
  store.applyThreadList({})
  assert.equal(store.hasThreadSupport.value, false)
})

test('a thread that cannot be opened is forgotten, but not after other errors', async () => {
  let problem = new Error('Something else')
  const { store, names } = setup({ answer: () => problem })
  store.applyThreadList({ threads: [thread('a')] })
  await assert.rejects(store.loadThread('a'))
  assert.deepEqual(names(), ['a'])
  problem = new Error('Thread not found')
  assert.equal(await store.loadThread('a'), null)
  assert.deepEqual(names(), [])
})

test('only messages in followed threads are unread and heard', () => {
  const followed = new Set(['followed'])
  const heard = []
  const known = ref([channel('text'), channel('followed', 'thread'), channel('seen', 'thread')])
  const store = useMessages({
    currentUser: ref({ id: 'me' }), channels: computed(() => known.value), activeChannelId: ref('text'), activeMainPanel: ref({ type: 'text', channelId: 'text' }), lastError: ref(null),
    isInboxOpen: () => false, isFollowed: (id) => followed.has(id), hasThreads: () => true, canInChannel: () => true, send: () => true,
    normalizeMessageReactions: (list) => list, normalizeIncomingMessage: (entry) => entry, normalizeIncomingMessages: (list) => list,
    playNewMessageNotificationSound: ({ channel_id }) => heard.push(channel_id)
  })
  const say = (channel_id, id = channel_id, user_id = 'other') => store.handlers.new_message({ message: { id, channel_id, user_id, content: 'x', created_at: '2026-01-01 00:00:00' } }, false)
  say('followed', 'own', 'me')
  assert.equal(store.unreadChannelIds.value.size, 0, 'what somebody writes on another device is not new to them')
  for (const id of ['followed', 'seen', 'unknown']) say(id)
  assert.deepEqual([[...store.unreadChannelIds.value], heard], [['followed'], ['followed']])
  assert.equal(store.messages.value.unknown, undefined)

  say('text', 'm1')
  store.showThread(thread('t', { starter_message_id: 'm1' }))
  assert.equal(store.messages.value.text[0].thread.id, 't')
  store.showThread(thread('t', { starter_message_id: 'm1', name: 'renamed' }))
  assert.equal(store.messages.value.text[0].thread.name, 'renamed')
  store.removeThread('t', 'text')
  assert.equal(store.messages.value.text[0].thread, null)
})

test('the channel list shows threads below their channel', () => {
  const view = (input) => buildChannelListView({
    categories: [{ id: 'cat', name: 'cat', position: 0 }], channels: [channel('a', 'text', { category_id: 'cat' }), channel('b', 'forum', { category_id: 'cat' })],
    threads: [channel('t1', 'thread', { parent_id: 'a' }), channel('t2', 'thread', { parent_id: 'b' }), channel('t3', 'thread', { parent_id: 'missing' })],
    roles: [], userRoleIds: [], userRoleKeys: [], userPermissions: [], isAdmin: false, canManageChannels: false, collapsedCategoryIds: [], unreadChannelIds: ['t1'],
    mentionedChannelIds: [], activeMainPanel: { type: 'text', channelId: 't2' }, activeVoiceChannelId: null, voiceParticipantChannelIds: [], uncategorizedCategoryDeleted: true, ...input
  })
  const [cat] = view({}).categories
  assert.deepEqual(cat.channels.map(({ id, threads }) => [id, threads.map((entry) => [entry.id, entry.isActive, entry.isUnread])]), [['a', [['t1', false, true]]], ['b', [['t2', true, false]]]])
  const [collapsed] = view({ collapsedCategoryIds: ['cat'] }).categories
  assert.deepEqual([collapsed.showChannels, collapsed.channels.map(({ id, isRendered, threads }) => [id, isRendered, threads.length])], [true, [['a', false, 0], ['b', true, 1]]],
    'an open thread keeps its channel in view')
  assert.equal(view({ activeMainPanel: { type: 'forum', channelId: 'b' } }).categories[0].channels[1].isActive, true)
})

test('lists of threads stay in order while things change', () => {
  const { placeThread, sortThreads } = core
  const filter = { search: '', tagIds: [], sort: 'activity' }
  const at = (id, last_activity_at, extra) => thread(id, { last_activity_at, ...extra })
  const ids = (list) => list.map(({ id }) => id).join('')
  const list = sortThreads([at('a', 5), at('b', 9), at('p', 1, { pinned: true })], filter)
  assert.equal(ids(list), 'pba')
  assert.equal(ids(placeThread(list, at('a', 10), filter, true)), 'pab')
  assert.equal(ids(placeThread(list, at('new', 2), filter, true)), 'pbanew')
  assert.equal(ids(placeThread(list, at('new', 2), filter, false)), 'pba', 'it is on a later page')
  assert.equal(ids(placeThread([], at('new', 2), filter, false)), 'new')
  assert.equal(ids(placeThread(list, at('b', 9, { archived: true }), { ...filter, archived: false }, true)), 'pa')
  assert.equal(ids(sortThreads(list, { ...filter, search: 'x' })), 'bap', 'whoever searches gets the newest first')
  const tagged = at('a', 1, { name: 'Ünique Title', tag_ids: ['x', 'y'] })
  assert.equal(core.matchesThread(tagged, { ...filter, search: ' title  unique', tagIds: ['y'] }), true)
  assert.equal(core.matchesThread(tagged, { ...filter, tagIds: ['y', 'z'] }), false)
})

test('names and numbers read well', () => {
  assert.equal(core.suggestThreadName('\n  Hello there \nsecond line'), 'Hello there')
  const long = core.suggestThreadName('word '.repeat(40))
  assert.ok(long.length <= 61 && long.endsWith('word…'), long)
  assert.equal(core.suggestThreadName('x'.repeat(200)).length, 61)
  assert.equal(core.suggestThreadName(''), '')
  assert.deepEqual([[1, false], [2, false], [1, true], [2, true], [0, true]].map(([message_count, isPost]) => core.describeCount(thread('a', { message_count }), isPost)),
    ['1 message', '2 messages', '0 replies', '1 reply', '0 replies'])
})

test('a thread has the notification settings of its channel, apart from its own', () => {
  const setting = (channel_id, extra) => ({ channel_id, level: null, suppress_everyone: null, muted_until: null, ...extra })
  const effective = (settings) => rules.withThreadSettings(settings, 't', 'text', 1000).find(({ channel_id }) => channel_id === 't')
  assert.equal(effective([setting('text', { level: 'mentions' })]).level, 'mentions')
  assert.equal(effective([setting('text', { level: 'mentions' }), setting('t', { level: 'all' })]).level, 'all')
  assert.equal(effective([setting('text', { muted_until: 5000 })]).muted_until, 5000)
  assert.equal(effective([setting('text', { muted_until: 500 })]).muted_until, null, 'the time is over')
})
