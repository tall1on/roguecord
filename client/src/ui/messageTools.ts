import { computed, reactive, ref, shallowRef } from 'vue'
import { useChatStore, type Message } from '../stores/chat'
import { canDeleteMessage, canEditMessage } from '../utils/messageRights'

/** The server takes this many at once. */
export const MAX_SELECTED_MESSAGES = 200

/** The message whose text is being changed. */
export const editedMessageId = ref<string | null>(null)

/** Edits the last own message in view. Returns false if there is none. */
export const editLastMessage = () => {
  const own = [...useChatStore().activeChannelMessages].reverse().find((message) => canEditMessage(message))
  if (own) editedMessageId.value = own.id
  return Boolean(own)
}

/** What is open next to the messages. */
type MessagePanel = 'search' | 'pins' | 'threads'
export const messagePanel = ref<MessagePanel | null>(null)
export const toggleMessagePanel = (panel: MessagePanel) => { messagePanel.value = messagePanel.value === panel ? null : panel }

/** Messages chosen to be deleted together, in the open channel. */
export const messageSelection = shallowRef<{ channelId: string; ids: Set<string> } | null>(null)
export const selectedMessages = computed(() => {
  const selection = messageSelection.value
  return selection ? useChatStore().activeChannelMessages.filter((message) => selection.ids.has(message.id)) : []
})
let lastSelectedId: string | null = null

export const startMessageSelection = (message: Message) => {
  editedMessageId.value = null
  lastSelectedId = message.id
  messageSelection.value = { channelId: message.channel_id, ids: reactive(new Set(canDeleteMessage(message) ? [message.id] : [])) }
}
export const stopMessageSelection = () => { messageSelection.value = null }

/** Adds or removes a message, with `range` also everything between it and the one before. */
export const toggleMessageSelection = (message: Message, range = false) => {
  const ids = messageSelection.value?.ids
  if (!ids) return
  const add = !ids.has(message.id)
  const list = useChatStore().activeChannelMessages
  const to = list.findIndex((entry) => entry.id === message.id)
  const from = range ? list.findIndex((entry) => entry.id === lastSelectedId) : -1
  for (const entry of from < 0 ? [message] : list.slice(Math.min(from, to), Math.max(from, to) + 1)) {
    if (!add) ids.delete(entry.id)
    else if (ids.size < MAX_SELECTED_MESSAGES && canDeleteMessage(entry)) ids.add(entry.id)
  }
  lastSelectedId = message.id
}

export const resetMessageTools = () => {
  editedMessageId.value = null
  messagePanel.value = null
  messageSelection.value = null
}
