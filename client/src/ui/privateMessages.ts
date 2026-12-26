import { reactive, ref } from 'vue'
import type { MessageRef } from '../utils/inboxTypes'

/** The key of the private message whose text is being changed. */
export const editedLetter = ref<string | null>(null)
/** What the next message of a conversation answers. */
export const letterReplies = reactive(new Map<string, MessageRef>())
