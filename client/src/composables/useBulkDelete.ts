import { ref } from 'vue'
import { useChatStore } from '../stores/chat'

export type BulkDeleteResult = { deleted: number; skipped: number; more: boolean }

/** Asks the server to delete several messages. `payload` says which. */
export const useBulkDelete = (channelId: string) => {
  const chat = useChatStore()
  const busy = ref(false)
  const error = ref('')

  const bulkDelete = async (payload: Record<string, unknown>): Promise<BulkDeleteResult | null> => {
    if (busy.value) return null
    busy.value = true
    error.value = ''
    try {
      return await chat.request('bulk_delete_messages', { channel_id: channelId, ...payload }, ({ type, payload: answer }) =>
        type === 'bulk_delete_success' && answer.channel_id === channelId ? answer as BulkDeleteResult : null, 60_000)
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : 'Could not delete the messages'
      return null
    } finally {
      busy.value = false
    }
  }
  return { busy, error, bulkDelete }
}
