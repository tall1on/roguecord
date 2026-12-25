import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import { ref, nextTick } from 'vue'
import { loadModules } from './loadModule.mjs'

let useMessages, MAX_MESSAGE_LENGTH
before(async () => { [{ useMessages }, { MAX_MESSAGE_LENGTH }] = await loadModules('/src/stores/chat/messages.ts', '/src/utils/messageText.ts') })

const message = (number, extra = {}) => ({
  id: `m${number}`, channel_id: 'c', user_id: 'other', content: `text ${number}`, reactions: [],
  created_at: `2026-01-01 00:${String(Math.floor(number / 60)).padStart(2, '0')}:${String(number % 60).padStart(2, '0')}`, ...extra
})
const range = (from, to) => Array.from({ length: to - from }, (_, index) => message(from + index))

function setup() {
  const sent = []
  const activeMainPanel = ref({ type: 'text', channelId: 'c' })
  const store = useMessages({
    currentUser: ref({ id: 'me' }), channels: ref([{ id: 'c', type: 'text' }, { id: 'd', type: 'text' }]), activeChannelId: ref('c'),
    activeMainPanel, lastError: ref(null), isInboxOpen: () => false, canInChannel: () => true,
    send: (type, payload) => { sent.push({ type, ...payload }); return true },
    normalizeMessageReactions: (reactions) => reactions, normalizeIncomingMessage: (entry) => entry, normalizeIncomingMessages: (list) => list,
    playNewMessageNotificationSound() {}
  })
  const page = (list, extra = {}) => store.handlers.messages_list({
    channel_id: 'c', messages: list, has_more: true, has_newer: false, is_older_page: false,
    before_created_at: list[0]?.created_at, before_id: list[0]?.id, after_created_at: list.at(-1)?.created_at, after_id: list.at(-1)?.id, ...extra
  }, false)
  const numbers = () => store.messages.value.c.map(({ id }) => Number(id.slice(1)))
  const jump = (number, from, to, extra = {}) => {
    store.expectMessagesAround('c', `m${number}`)
    page(range(from, to), { request_around_id: `m${number}`, has_newer: true, ...extra })
  }
  return { store, sent, page, numbers, jump, activeMainPanel, add: (entry) => store.handlers.new_message({ message: entry }, false) }
}
const between = (from, to) => Array.from({ length: to - from }, (_, index) => from + index)

test('after a jump, new messages leave no gap and both directions continue', () => {
  const { store, sent, page, numbers, jump, add } = setup()
  store.getMessages('c')
  page(range(75, 100))
  assert.equal(sent.at(-1).type, 'mark_channel_read')
  jump(40, 15, 66)
  assert.deepEqual(numbers(), between(15, 66))
  assert.equal(store.hasNewerMessagesForChannel('c'), true)
  sent.length = 0
  add(message(100))
  assert.deepEqual(numbers(), between(15, 66))
  assert.equal(store.missedMessagesOfChannel('c'), 1)
  assert.deepEqual(sent, [], 'an old page is not marked as read')

  assert.equal(store.loadNewerMessages('c'), true)
  assert.deepEqual(sent.pop(), { type: 'get_messages', channel_id: 'c', after_created_at: message(65).created_at, after_id: 'm65' })
  assert.equal(store.loadOlderMessages('c'), false, 'one page at a time')
  page(range(66, 91), { request_after_id: 'm65', has_more: null, has_newer: true })
  assert.equal(store.loadOlderMessages('c'), true)
  assert.equal(sent.pop().before_id, 'm15')
  page(range(0, 15), { is_older_page: true, request_before_id: 'm15', has_more: false, has_newer: null })
  assert.deepEqual(numbers(), between(0, 91))
  assert.equal(store.hasNewerMessagesForChannel('c'), true, 'an older page changes nothing at the other end')

  store.loadNewerMessages('c')
  // Arrives while the last page is on its way, which was read before.
  add(message(101))
  page(range(91, 101), { request_after_id: 'm90', has_more: null, has_newer: false })
  assert.deepEqual(numbers(), between(0, 102))
  assert.equal(store.missedMessagesOfChannel('c'), 0)
  assert.equal(store.hasOlderMessagesForChannel('c'), false)
  assert.equal(sent.at(-1).last_read_message_id, 'm101')
  add(message(102))
  assert.equal(numbers().at(-1), 102)
})

test('answers to replaced requests are ignored', () => {
  const { store, sent, page, numbers, jump } = setup()
  store.getMessages('c')
  store.expectMessagesAround('c', 'm10')
  page(range(75, 100))
  assert.equal(store.messages.value.c, undefined)
  page(range(0, 36), { request_around_id: 'm10', has_newer: true })
  assert.deepEqual(numbers(), between(0, 36))
  jump(50, 25, 76)
  store.loadNewerMessages('c')
  store.getMessages('c')
  page(range(76, 90), { request_after_id: 'm75', has_newer: true })
  assert.deepEqual(numbers(), between(25, 76))
  page(range(75, 100))
  assert.deepEqual(numbers(), between(75, 100))
  assert.equal(store.hasNewerMessagesForChannel('c'), false)
  // A message that cannot be opened: the newest ones come back.
  store.expectMessagesAround('c', 'gone')
  sent.length = 0
  store.giveUpMessagesAround('c', 'gone')
  assert.deepEqual(sent, [{ type: 'get_messages', channel_id: 'c' }])
})

test('what happens while a page is on its way counts for the page', () => {
  const { store, page } = setup()
  store.getMessages('c')
  store.handlers.message_updated({ message: { ...message(2), content: 'new', edited_at: 'now' } }, false)
  store.handlers.message_pin_updated({ channel_id: 'c', message_id: 'm3', pinned_at: 'now', pinned_by: 'me' }, false)
  store.handlers.messages_deleted({ channel_id: 'c', message_ids: ['m1', 'm4'] }, false)
  page([...range(0, 5), message(5, { reply_to_message: message(2) })])
  const list = store.messages.value.c
  assert.deepEqual(list.map(({ id }) => id), ['m0', 'm2', 'm3', 'm5'])
  assert.deepEqual([list[1].content, list[1].edited_at, list[2].pinned_at, list[3].reply_to_message.content], ['new', 'now', 'now', 'new'])
})

test('an edit keeps reactions and pin, and changes the replies', () => {
  const { store, page } = setup()
  store.getMessages('c')
  const reactions = [{ emoji: '👍', count: 1, reacted_by_current_user: true }]
  page([message(1, { reactions, pinned_at: 'then' }), message(2, { reply_to_message: message(1) }), message(3)])
  const [, , untouched] = store.messages.value.c
  store.handlers.message_updated({ message: { ...message(1), content: 'edited', edited_at: 'now', embeds: [{ url: 'x' }] } }, false)
  const [first, reply, third] = store.messages.value.c
  assert.deepEqual([first.content, first.reactions, first.pinned_at, first.embeds.length], ['edited', reactions, 'then', 1])
  assert.equal(reply.reply_to_message.content, 'edited')
  assert.equal(reply.content, 'text 2')
  assert.equal(third, untouched)
})

test('leaving a channel in its history marks missed messages as unread', async () => {
  const { store, jump, add, activeMainPanel } = setup()
  jump(40, 15, 66)
  add(message(100))
  assert.equal(store.unreadChannelIds.value.has('c'), false)
  activeMainPanel.value = { type: 'text', channelId: 'd' }
  await nextTick()
  assert.equal(store.unreadChannelIds.value.has('c'), true)
})

test('a lost connection ends loading, and older servers do not offer the new tools', () => {
  const { store, page, numbers } = setup()
  store.getMessages('c')
  assert.equal(store.isLoadingMessagesForChannel('c'), true)
  store.forgetMessageRequests()
  assert.equal(store.isLoadingMessagesForChannel('c'), false)
  store.getMessages('c')
  store.handlers.messages_list({ channel_id: 'c', messages: range(0, 3), has_more: false }, false)
  assert.deepEqual(numbers(), [0, 1, 2])
  assert.equal(store.hasMessageTools.value, false)
  store.getMessages('c')
  page(range(0, 3))
  assert.equal(store.hasMessageTools.value, true)
  assert.throws(() => store.sendMessage('c', 'x'.repeat(MAX_MESSAGE_LENGTH + 1)), /more than/)
})
