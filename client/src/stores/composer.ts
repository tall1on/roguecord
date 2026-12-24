import { defineStore } from 'pinia'
import { reactive, ref } from 'vue'
import type { Message } from './chat'

export type MessageDraft = {
  text: string
  files: File[]
  replyTo: Message | null
  error: string
}

const emptyDraft = (): MessageDraft => ({ text: '', files: [], replyTo: null, error: '' })

/** What is being written, for each channel. The menu of a message and the input share it. */
export const useComposerStore = defineStore('composer', () => {
  const drafts = new Map<string, MessageDraft>()
  /** Uploads share one progress display, so only one message is sent at a time. */
  const isSending = ref(false)

  const getDraft = (channelId: string): MessageDraft => {
    let draft = drafts.get(channelId)
    if (!draft) drafts.set(channelId, draft = reactive(emptyDraft()) as MessageDraft)
    return draft
  }
  const clearDraft = (channelId: string) => { Object.assign(getDraft(channelId), emptyDraft()) }

  return { isSending, getDraft, clearDraft }
})
