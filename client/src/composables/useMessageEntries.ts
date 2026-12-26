import { onScopeDispose, shallowRef, watch } from 'vue'
import { useChatStore, type Message } from '../stores/chat'
import { useMessageTextStore } from '../stores/messageText'
import {
  buildMessageViewEntries,
  createChatViewRoleContext,
  toChatViewMessage,
  type ChatViewEntry,
  type ChatViewMessagesInput
} from '../utils/chatViewCore'
import { computeMessagesViewInWorker, isChatViewWorkerAvailable } from '../utils/chatViewWorkerClient'
import { getHour12 } from '../utils/timeFormat'

/**
 * Messages prepared for display, in the worker if there is one. Until it is done, the previous entries stay.
 * `listId` names what is listed: another list replaces the entries at once.
 */
export const useMessageEntries = (listId: () => string, messages: () => readonly Message[], now: () => number = Date.now) => {
  const chat = useChatStore()
  const messageText = useMessageTextStore()
  const entries = shallowRef<ChatViewEntry[]>([])
  let shownList: string | null = null
  let requested = 0
  let shown = 0

  const show = (id: string, generation: number, next: ChatViewEntry[]) => {
    if (generation < shown) return
    shown = generation
    shownList = id
    entries.value = next
  }

  watch((): ChatViewMessagesInput => ({
    channelId: listId(),
    messages: messages().map((message) => toChatViewMessage(message)),
    now: now(),
    hour12: getHour12(),
    embedParentHost: window.location.hostname,
    currentUserId: chat.currentUser?.id || null,
    currentUserRoleIds: [...chat.currentUser?.role_ids ?? []],
    roleContext: createChatViewRoleContext(chat.serverRoles),
    mentionNames: messageText.namesIn(messages().flatMap(({ content, embed_text, reply_to_message: reply, command }) =>
      [content, embed_text ?? '', reply?.content || reply?.embed_text || '', command?.user_id ? `<@${command.user_id}>` : '']))
  }), (input) => {
    const generation = ++requested
    const id = input.channelId
    if (shownList !== id || !isChatViewWorkerAvailable()) return show(id, generation, buildMessageViewEntries(input))
    computeMessagesViewInWorker(input)
      .then((next) => { if (shownList === id) show(id, generation, next) })
      .catch(() => { if (generation === requested) show(id, generation, buildMessageViewEntries(input)) })
  }, { immediate: true })

  onScopeDispose(() => { shown = Infinity })
  return entries
}
