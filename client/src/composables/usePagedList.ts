import { ref, shallowRef } from 'vue'
import { useChatStore } from '../stores/chat'

type PagedList<T> = {
  /** Message type of the question and of the answer. */
  ask: string
  answer: string
  params: () => object
  items: (payload: any) => T[]
  /** What to add to the question for the next page, or null at the end. */
  next: (payload: any) => object | null
}

/** A long list from the server that arrives in pages. Answers to outdated questions are ignored. */
export const usePagedList = <T>({ ask, answer, params, items, next }: PagedList<T>) => {
  const chat = useChatStore()
  const entries = shallowRef<T[]>([])
  const following = shallowRef<object | null>(null)
  const loading = ref(false)
  const loaded = ref(false)
  const error = ref('')
  let latest = 0

  const load = async (more = false) => {
    const id = ++latest
    const request_id = `${ask}-${id}`
    loading.value = true
    error.value = ''
    try {
      const payload = await chat.request<any>(ask, { ...params(), ...(more ? following.value : {}), request_id }, (message) =>
        message?.type === answer && message.payload?.request_id === request_id ? message.payload : null)
      if (id !== latest) return
      entries.value = more ? [...entries.value, ...items(payload)] : items(payload)
      following.value = next(payload)
      loaded.value = true
    } catch (reason) {
      if (id === latest) error.value = reason instanceof Error ? reason.message : 'Could not load the list'
    } finally {
      if (id === latest) loading.value = false
    }
  }

  return { entries, hasMore: () => following.value !== null, loading, loaded, error, load }
}
