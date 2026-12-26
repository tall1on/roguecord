<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Archive, CornerUpLeft, Lock } from 'lucide-vue-next'
import { useChatStore, type Channel, type Message } from '../../stores/chat'
import { useMessageTextStore } from '../../stores/messageText'
import { onServerEvent } from '../../stores/serverEvents'
import { jumpToMessage } from '../../ui/messageNavigation'
import { changeThread } from '../../ui/threads'
import { canArchiveThread } from '../../utils/threadRights'
import ThreadTag from './ThreadTag.vue'

const props = defineProps<{ channel: Channel }>()
const chat = useChatStore()
const messageText = useMessageTextStore()
const thread = computed(() => chat.threads.get(props.channel.id))
const parent = computed(() => chat.channels.find(({ id }) => id === props.channel.parent_id))
const tags = computed(() => parent.value?.tags?.filter(({ id }) => thread.value?.tag_ids.includes(id)) ?? [])

/** The message in the channel that the thread is about. */
const starter = shallowRef<Message | null>(null)
const canRead = computed(() => chat.canInChannel(props.channel.id, 'read_message_history'))
let generation = 0
const load = async (id: string) => {
  const current = ++generation
  try {
    // This also tells whether the member follows it, and whether it still exists.
    const answer = await chat.loadThread(id)
    if (current !== generation) return
    const message = answer?.starter as Message | null | undefined
    starter.value = message && message.channel_id !== id ? chat.normalizeIncomingMessage(message) : null
  } catch {
    // The thread works without it.
  }
}
watch(() => props.channel.id, (id) => {
  starter.value = null
  void load(id)
}, { immediate: true })
const stops = [
  onServerEvent('channels_list', () => void load(props.channel.id)),
  onServerEvent('message_updated', ({ message }) => { if (starter.value && message.id === starter.value.id) starter.value = { ...starter.value, content: message.content } }),
  onServerEvent(['message_deleted', 'messages_deleted'], ({ message_id, message_ids }) => { if ((message_ids ?? [message_id]).includes(starter.value?.id)) starter.value = null })
]
onScopeDispose(() => {
  generation++
  for (const stop of stops) stop()
})

const opening = ref(false)
const unarchive = async () => {
  if (!thread.value || opening.value) return
  opening.value = true
  await changeThread(thread.value, { archived: false })
  opening.value = false
}
</script>

<template>
  <div v-if="thread && ((starter && canRead) || tags.length || thread.archived || thread.locked)" class="shrink-0 space-y-1.5 border-b border-white/5 bg-zinc-900/30 px-4 py-2 text-xs text-zinc-400">
    <button v-if="starter && canRead" type="button" class="flex max-w-full items-center gap-1.5 rounded-md text-left hover:text-white touch:min-h-9" title="Go to the message this thread is about" @click="jumpToMessage(starter.channel_id, starter.id)">
      <CornerUpLeft class="h-3.5 w-3.5 shrink-0" />
      <span class="shrink-0 font-semibold text-zinc-300">{{ starter.user?.username ?? 'Somebody' }}</span>
      <span class="truncate">{{ messageText.toPlain(starter.content, { preview: true }) || 'Sent an attachment' }}</span>
    </button>
    <div v-if="tags.length" class="flex flex-wrap gap-1.5"><ThreadTag v-for="tag in tags" :key="tag.id" :tag="tag" /></div>
    <p v-if="thread.locked" class="flex items-center gap-1.5"><Lock class="h-3.5 w-3.5 shrink-0" />Locked. Only members who manage threads can write here.</p>
    <p v-if="thread.archived" class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Archive class="h-3.5 w-3.5 shrink-0" />Archived.
      <button v-if="canArchiveThread(thread)" type="button" class="font-medium text-indigo-300 hover:text-white touch:min-h-9" :disabled="opening" @click="unarchive">Open it again</button>
    </p>
  </div>
</template>
