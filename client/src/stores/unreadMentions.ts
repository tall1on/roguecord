import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { mentionsUser } from '../utils/mentions'
import { useChatStore, type Message } from './chat'
import type { ChannelUnreadState } from './chat/types'
import { onServerEvent, onServerReset } from './serverEvents'

/** Messages that mention the signed-in member in channels they have not read yet. */
export const useUnreadMentionsStore = defineStore('unreadMentions', () => {
  const chat = useChatStore()
  /** Message ids by channel. */
  const unread = ref(new Map<string, Set<string>>())

  const idsOf = (channelId: string) => chat.unreadChannelIds.has(channelId) ? unread.value.get(channelId) : undefined
  const countIn = (channelId: string) => idsOf(channelId)?.size ?? 0
  const channelIds = computed(() => [...unread.value.keys()].filter((id) => countIn(id) > 0))
  const total = computed(() => channelIds.value.reduce((sum, id) => sum + countIn(id), 0))

  const forget = (channelId: string, messageId: string) => {
    const ids = unread.value.get(channelId)
    if (ids?.delete(messageId) && !ids.size) unread.value.delete(channelId)
  }

  onServerEvent('channels_list', ({ unreadStates }: { unreadStates?: ChannelUnreadState[] }) => {
    if (!Array.isArray(unreadStates)) return
    unread.value = new Map(unreadStates.flatMap(({ channel_id, mention_message_ids: ids }): [string, Set<string>][] =>
      Array.isArray(ids) && ids.length ? [[channel_id, new Set(ids)]] : []))
  })
  onServerEvent('new_message', ({ message }: { message?: Message }) => {
    // The open channel is read at once.
    if (!message || message.user_id === chat.currentUser?.id || !chat.unreadChannelIds.has(message.channel_id)) return
    if (!mentionsUser(message, chat.currentUser)) return
    const ids = unread.value.get(message.channel_id)
    if (ids) ids.add(message.id)
    else unread.value.set(message.channel_id, new Set([message.id]))
  })
  onServerEvent('message_updated', ({ message }: { message?: Message }) => {
    if (message && !mentionsUser(message, chat.currentUser)) forget(message.channel_id, message.id)
  })
  onServerEvent('message_deleted', ({ channel_id, message_id }) => forget(channel_id, message_id))
  onServerEvent('messages_deleted', ({ channel_id, message_ids }) => {
    if (Array.isArray(message_ids)) for (const id of message_ids) forget(channel_id, id)
  })
  onServerReset(() => unread.value.clear())

  // Reading a channel, on this or another device, reads its mentions.
  watch(() => chat.unreadChannelIds, (channels) => {
    for (const id of [...unread.value.keys()]) if (!channels.has(id)) unread.value.delete(id)
  })

  return { countIn, channelIds, total }
})
