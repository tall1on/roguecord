import { defineStore } from 'pinia'
import { computed, reactive, ref, shallowRef } from 'vue'
import { getSearchPayload, hasSearch, type MessageSearchFilters } from '../utils/messageSearchCore'
import { useChatStore, type Message } from './chat'
import { onServerEvent, onServerReset } from './serverEvents'

const emptyFilters = (): MessageSearchFilters => ({ query: '', authorId: null, channelId: null, has: [], since: '', until: '' })

/** The search and its results. They stay while the panel is closed, to look at the next result. */
export const useMessageSearchStore = defineStore('messageSearch', () => {
  const chat = useChatStore()
  const filters = reactive(emptyFilters())
  const results = shallowRef<Message[]>([])
  const next = ref<string | null>(null)
  const loading = ref(false)
  const error = ref('')
  /** Whether `results` belong to a search, so that none is an answer. */
  const searched = ref(false)
  let generation = 0

  const active = computed(() => hasSearch(filters))

  const load = async (cursor: string | null) => {
    const current = ++generation
    error.value = ''
    if (!active.value) {
      results.value = []
      next.value = null
      searched.value = loading.value = false
      return
    }
    loading.value = true
    const requestId = String(current)
    try {
      const page = await chat.request('search_messages', { ...getSearchPayload(filters), cursor, request_id: requestId }, ({ type, payload }) =>
        type === 'search_results' && payload.request_id === requestId ? payload as { messages: Message[]; next: string | null } : null, 30_000)
      if (current !== generation) return
      const known = new Set(cursor ? results.value.map((message) => message.id) : [])
      const found = page.messages.filter((message) => !known.has(message.id)).map((message) => chat.normalizeIncomingMessage(message))
      results.value = cursor ? [...results.value, ...found] : found
      next.value = page.next
      searched.value = true
    } catch (reason) {
      if (current !== generation) return
      error.value = reason instanceof Error ? reason.message : 'The search did not work'
    } finally {
      if (current === generation) loading.value = false
    }
  }

  const reset = () => {
    Object.assign(filters, emptyFilters())
    void load(null)
  }

  const change = (messages: Message[]) => { if (searched.value) results.value = messages }
  onServerEvent('message_updated', ({ message }) => {
    change(results.value.map((entry) => entry.id === message?.id ? { ...entry, content: message.content, edited_at: message.edited_at } : entry))
  })
  onServerEvent(['message_deleted', 'messages_deleted'], ({ message_id, message_ids }) => {
    const deleted = new Set<string>(message_ids ?? [message_id])
    change(results.value.filter((entry) => !deleted.has(entry.id)))
  })
  // The threads of a channel are gone with it, and are not known anymore either.
  onServerEvent(['channel_deleted', 'thread_deleted'], () => {
    const known = new Set(chat.channels.map(({ id }) => id))
    change(results.value.filter((entry) => known.has(entry.channel_id)))
    if (filters.channelId && !known.has(filters.channelId)) filters.channelId = null
  })
  onServerReset(reset)

  return { filters, results, next, loading, error, searched, active, run: () => load(null), more: () => load(next.value), reset }
})
