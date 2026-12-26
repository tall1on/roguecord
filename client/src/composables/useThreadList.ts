import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useChatStore, type Message, type Thread } from '../stores/chat'
import { onServerEvent } from '../stores/serverEvents'
import { requestThread } from '../ui/threads'
import { placeThread, sortThreads, type ThreadFilter } from '../utils/threadListCore'

const TYPING_PAUSE_MS = 300
const MAX_SEARCH_LENGTH = 100

type Page = { threads: Thread[]; next: string | null; starters: Message[] }

/** The threads of a channel, a page at a time. The list stays up to date while it is shown. */
export const useThreadList = (channelId: () => string, filter: () => ThreadFilter) => {
  const chat = useChatStore()
  const threads = shallowRef<Thread[]>([])
  /** The first messages of posts in a forum, by thread. */
  const starters = shallowRef<ReadonlyMap<string, Message>>(new Map())
  const next = ref<string | null>(null)
  const loading = ref(true)
  const error = ref('')
  let generation = 0
  /** What happened while a page was on its way. It can be from before that. */
  let changes: (() => void)[] = []

  const addStarters = (messages: readonly Message[]) => {
    starters.value = new Map([...starters.value, ...messages.map((message) => [message.channel_id, chat.normalizeIncomingMessage(message)] as const)])
  }

  const load = async (cursor: string | null) => {
    const current = ++generation
    const channel_id = channelId()
    const { archived, search, tagIds, sort } = filter()
    loading.value = true
    error.value = ''
    changes = []
    try {
      const page = await requestThread('get_threads', { channel_id, archived, search: search.trim().slice(0, MAX_SEARCH_LENGTH), tag_ids: tagIds, sort, cursor }, 'threads_page', (payload) => payload as Page)
      if (current !== generation) return
      const known = new Set(page.threads.map(({ id }) => id))
      threads.value = sortThreads(cursor ? [...threads.value.filter(({ id }) => !known.has(id)), ...page.threads] : page.threads, filter())
      next.value = page.next
      if (!cursor) starters.value = new Map()
      addStarters(page.starters)
      for (const change of changes) change()
    } catch (reason) {
      if (current !== generation) return
      error.value = reason instanceof Error ? reason.message : 'Could not load the threads'
    } finally {
      if (current === generation) loading.value = false
    }
  }
  const reload = () => { if (chat.isConnected) void load(null) }

  const apply = (change: () => void) => {
    if (loading.value) changes.push(change)
    change()
  }
  const place = (thread: Thread) => {
    threads.value = placeThread(threads.value, thread, filter(), next.value === null)
    if (!thread.starter_message_id || starters.value.has(thread.id) || !threads.value.some(({ id }) => id === thread.id)) return
    if (chat.channels.find(({ id }) => id === thread.parent_id)?.type !== 'forum') return
    requestThread('get_thread', { thread_id: thread.id }, 'thread', ({ starter }) => ({ starter: starter as Message | null }))
      .then(({ starter }) => { if (starter) addStarters([starter]) }, () => {})
  }
  const changeStarter = (channel_id: string, change: (message: Message) => Message | null) => {
    const message = starters.value.get(channel_id)
    const changed = message && change(message)
    if (changed === message) return
    const all = new Map(starters.value)
    if (changed) all.set(channel_id, changed)
    else all.delete(channel_id)
    starters.value = all
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  watch([channelId, () => filter().archived, () => filter().sort, () => filter().tagIds.join()], ([id], [previous]) => {
    clearTimeout(timer)
    if (id !== previous) {
      threads.value = []
      next.value = null
    }
    void load(null)
  }, { immediate: true })
  watch(() => filter().search.trim(), () => {
    clearTimeout(timer)
    timer = setTimeout(reload, TYPING_PAUSE_MS)
  })

  const stops = [
    onServerEvent('thread_updated', ({ thread }: { thread: Thread }) => { if (thread.parent_id === channelId()) apply(() => place(thread)) }),
    onServerEvent('thread_deleted', ({ thread_id }) => apply(() => { threads.value = threads.value.filter(({ id }) => id !== thread_id) })),
    onServerEvent('message_updated', ({ message }: { message: Message }) =>
      changeStarter(message.channel_id, (starter) => starter.id === message.id ? { ...starter, content: message.content } : starter)),
    onServerEvent(['message_deleted', 'messages_deleted'], ({ channel_id, message_id, message_ids }) =>
      changeStarter(channel_id, (starter) => (message_ids ?? [message_id]).includes(starter.id) ? null : starter)),
    // After a reconnect.
    onServerEvent('channels_list', reload)
  ]
  onScopeDispose(() => {
    generation++
    clearTimeout(timer)
    for (const stop of stops) stop()
  })

  return {
    threads, starters, loading, error,
    hasMore: computed(() => next.value !== null),
    more: () => { if (next.value !== null && !loading.value) void load(next.value) }
  }
}
