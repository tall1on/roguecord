import { defineStore } from 'pinia'
import { computed, reactive, watch } from 'vue'
import { useChatStore } from './chat'
import { useComposerStore } from './composer'
import { onServerEvent, onServerReset } from './serverEvents'

const REPEAT_MS = 4000
/** A little longer than it takes until somebody who is still typing says so again. */
const FORGET_MS = 6500

/** Who is typing where. */
export const useTypingStore = defineStore('typing', () => {
  const chat = useChatStore()
  const composer = useComposerStore()
  /** channel_id -> user_id -> the timer that forgets it. */
  const typing = reactive(new Map<string, Map<string, ReturnType<typeof setTimeout>>>())

  const forget = (channelId: string, userId: string) => {
    const users = typing.get(channelId)
    clearTimeout(users?.get(userId))
    users?.delete(userId)
  }
  const reset = () => {
    for (const users of typing.values()) for (const timer of users.values()) clearTimeout(timer)
    typing.clear()
  }

  onServerEvent('user_typing', ({ channel_id, user_id }) => {
    if (typeof channel_id !== 'string' || typeof user_id !== 'string' || user_id === chat.currentUser?.id) return
    forget(channel_id, user_id)
    if (!typing.has(channel_id)) typing.set(channel_id, new Map())
    typing.get(channel_id)!.set(user_id, setTimeout(() => forget(channel_id, user_id), FORGET_MS))
  })
  onServerEvent('new_message', ({ message }) => { if (message) forget(message.channel_id, message.user_id) })
  onServerReset(reset)
  // Nobody says anymore that they stopped.
  watch(() => chat.isConnected, (connected) => { if (!connected) reset() })

  const openChannelId = computed(() => chat.activeMainPanel.type === 'text' ? chat.activeMainPanel.channelId : null)
  let toldAt = 0
  watch([openChannelId, () => openChannelId.value ? composer.getDraft(openChannelId.value).text : ''], ([channelId, text], [previousId]) => {
    if (channelId !== previousId || !text.trim()) {
      toldAt = 0
      return
    }
    if (!channelId || !chat.isConnected || !chat.hasMessageTools || Date.now() - toldAt < REPEAT_MS) return
    toldAt = Date.now()
    chat.send('typing', { channel_id: channelId })
  })

  const typingNames = (channelId: string): string[] => [...typing.get(channelId)?.keys() ?? []]
    .flatMap((id) => chat.users.find((user) => user.id === id)?.username ?? [])

  return { typingNames }
})
