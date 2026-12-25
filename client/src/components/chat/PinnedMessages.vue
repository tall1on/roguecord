<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useMessageEntries } from '../../composables/useMessageEntries'
import { useOpenFromPanel } from '../../composables/useOpenFromPanel'
import { useChatStore, type Channel, type Message } from '../../stores/chat'
import { onServerEvent } from '../../stores/serverEvents'
import { canManageMessages } from '../../utils/messageRights'
import MessagePreview from './MessagePreview.vue'

const props = defineProps<{ channel: Channel }>()

const chatStore = useChatStore()
const open = useOpenFromPanel()
const messages = shallowRef<Message[]>([])
const limit = ref(0)
const loading = ref(true)
const error = ref('')

let generation = 0
const load = async () => {
  const current = ++generation
  try {
    const answer = await chatStore.request('get_pinned_messages', { channel_id: props.channel.id }, ({ type, payload }) =>
      type === 'pinned_messages' && payload.channel_id === props.channel.id ? payload as { messages: Message[]; limit: number } : null)
    if (current !== generation) return
    messages.value = answer.messages.map((message) => chatStore.normalizeIncomingMessage(message))
    limit.value = answer.limit
    error.value = ''
  } catch (reason) {
    if (current === generation) error.value = reason instanceof Error ? reason.message : 'Could not load the pinned messages'
  } finally {
    if (current === generation) loading.value = false
  }
}
onMounted(load)

const remove = (ids: string[]) => { messages.value = messages.value.filter((message) => !ids.includes(message.id)) }
const stops = [
  onServerEvent('message_pin_updated', ({ channel_id, message_id, pinned_at }) => {
    if (channel_id !== props.channel.id) return
    if (!pinned_at) remove([message_id])
    // Also while a list without this change is on its way.
    if (pinned_at || loading.value) void load()
  }),
  onServerEvent('message_updated', ({ message }) => {
    if (messages.value.some((entry) => entry.id === message?.id)) void load()
  }),
  onServerEvent('message_deleted', ({ message_id }) => remove([message_id])),
  onServerEvent('messages_deleted', ({ message_ids }) => remove(message_ids ?? [])),
  // After a reconnect.
  onServerEvent('channels_list', () => void load())
]
onBeforeUnmount(() => {
  generation++
  for (const stop of stops) stop()
})

const entries = useMessageEntries(() => `pins:${props.channel.id}`, () => messages.value.map((message) => ({ ...message, embeds: [] })))
const items = computed(() => entries.value.flatMap((entry) => entry.type === 'message'
  ? [{ entry, message: messages.value.find((message) => message.id === entry.messageId) }] : []))
const canUnpin = computed(() => canManageMessages(props.channel.id))
const unpin = async (message: Message | undefined) => {
  if (!message) return
  try {
    await chatStore.request('set_message_pinned', { channel_id: message.channel_id, message_id: message.id, pinned: false }, ({ type, payload }) =>
      type === 'message_pin_success' && payload.message_id === message.id ? true : null)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Could not unpin the message'
  }
}
</script>

<template>
  <div class="custom-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
    <p v-if="error" class="text-xs text-red-400" role="alert">{{ error }}</p>
    <p v-if="loading" class="py-6 text-center text-sm text-zinc-500" role="status">Loading...</p>
    <p v-else-if="!items.length && !error" class="py-6 text-center text-sm text-zinc-500">
      Nothing is pinned in #{{ channel.name }}.<template v-if="canUnpin"> Open the menu of a message to pin it.</template>
    </p>
    <template v-else>
      <p class="text-xs text-zinc-500">{{ items.length }} of {{ limit }} in #{{ channel.name }}</p>
      <MessagePreview v-for="item in items" :key="item.entry.key" :entry="item.entry" :message="item.message" @open="open(item.message)">
        <button v-if="canUnpin" type="button" class="rounded-md px-2 py-1 font-medium text-zinc-400 hover:bg-zinc-800 hover:text-white phone:px-3 phone:py-2.5" @click="unpin(item.message)">Unpin</button>
      </MessagePreview>
    </template>
  </div>
</template>
