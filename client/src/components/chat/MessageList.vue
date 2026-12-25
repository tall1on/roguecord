<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useChatStore, type Channel } from '../../stores/chat'
import {
  buildMessageViewEntries,
  createChatViewRoleContext,
  toChatViewMessage,
  type ChatViewEntry,
  type ChatViewMessagesInput
} from '../../utils/chatViewCore'
import { useMessageTextStore } from '../../stores/messageText'
import { computeMessagesViewInWorker, isChatViewWorkerAvailable } from '../../utils/chatViewWorkerClient'
import MessageItem from './MessageItem.vue'

const props = defineProps<{ channel: Channel }>()

const chatStore = useChatStore()
const messageText = useMessageTextStore()
const historyHidden = computed(() => !chatStore.canInChannel(props.channel.id, 'read_message_history'))
const messagesContainer = ref<HTMLElement | null>(null)
const preserveScrollOnNextRender = ref(false)
const previousScrollHeight = ref(0)
const isFetchingOlderMessages = ref(false)
const TOP_SCROLL_THRESHOLD_PX = 120
const BOTTOM_SCROLL_THRESHOLD_PX = 120
const currentTimeMs = ref(Date.now())
let currentTimeRefreshTimer: ReturnType<typeof window.setInterval> | null = null

const refreshCurrentTime = () => {
  currentTimeMs.value = Date.now()
}

onMounted(() => {
  refreshCurrentTime()
  currentTimeRefreshTimer = window.setInterval(refreshCurrentTime, 60_000)
  document.addEventListener('visibilitychange', refreshCurrentTime)
  window.addEventListener('focus', refreshCurrentTime)
})

onBeforeUnmount(() => {
  if (currentTimeRefreshTimer !== null) {
    window.clearInterval(currentTimeRefreshTimer)
    currentTimeRefreshTimer = null
  }
  document.removeEventListener('visibilitychange', refreshCurrentTime)
  window.removeEventListener('focus', refreshCurrentTime)
})

const messageViewInput = computed<ChatViewMessagesInput>(() => ({
  channelId: props.channel.id,
  messages: chatStore.activeChannelMessages.map((message) => toChatViewMessage(message)),
  now: currentTimeMs.value,
  embedParentHost: typeof window !== 'undefined' ? window.location.hostname : '',
  currentUserId: chatStore.currentUser?.id || null,
  currentUserRoleIds: [...chatStore.currentUser?.role_ids ?? []],
  roleContext: createChatViewRoleContext(chatStore.serverRoles),
  mentionNames: messageText.namesIn(chatStore.activeChannelMessages.flatMap((message) => [message.content, message.reply_to_message?.content ?? '']))
}))

const syncMessageEntries = computed<ChatViewEntry[]>(() => buildMessageViewEntries(messageViewInput.value))

type WorkerMessageState = {
  generation: number
  channelId: string
  entries: ChatViewEntry[]
}

const workerMessageState = shallowRef<WorkerMessageState | null>(null)
const isWorkerMessagesAvailable = ref(isChatViewWorkerAvailable())
const messageWorkerRequestGeneration = ref(0)
let isUnmounted = false

watch(
  messageViewInput,
  (input) => {
    const requestGeneration = ++messageWorkerRequestGeneration.value
    if (workerMessageState.value && workerMessageState.value.channelId !== input.channelId) {
      workerMessageState.value = null
    }
    if (!isWorkerMessagesAvailable.value || !input.channelId) {
      return
    }
    void computeMessagesViewInWorker(input)
      .then((entries) => {
        if (isUnmounted || requestGeneration !== messageWorkerRequestGeneration.value) {
          return
        }
        workerMessageState.value = {
          generation: requestGeneration,
          channelId: input.channelId,
          entries
        }
      })
      .catch(() => {
        if (isUnmounted || requestGeneration !== messageWorkerRequestGeneration.value) {
          return
        }
        isWorkerMessagesAvailable.value = false
        workerMessageState.value = null
      })
  },
  { immediate: true }
)

const activeChannelEntries = computed<ChatViewEntry[]>(() => {
  const channelId = props.channel.id
  const workerState = workerMessageState.value
  if (
    isWorkerMessagesAvailable.value
    && workerState
    && workerState.generation === messageWorkerRequestGeneration.value
    && workerState.channelId === channelId
  ) {
    return workerState.entries
  }
  return syncMessageEntries.value
})

const countRenderedMessages = (entries: readonly ChatViewEntry[] | undefined): number => {
  if (!entries) return 0
  let count = 0
  for (const entry of entries) {
    if (entry.type === 'message') count += 1
  }
  return count
}

onBeforeUnmount(() => {
  isUnmounted = true
  messageWorkerRequestGeneration.value += 1
})

const isNearBottom = (container: HTMLElement, threshold = BOTTOM_SCROLL_THRESHOLD_PX) => {
  const distance = container.scrollHeight - (container.scrollTop + container.clientHeight)
  return distance <= threshold
}

let olderMessagesFetchStartLength = 0
let followsNewest = true

const scrollToBottom = () => {
  followsNewest = true
  if (!messagesContainer.value) return
  messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight
}

// The on-screen keyboard shrinks the list, and on phones it is hidden behind the channel list.
watch(messagesContainer, (container, _, onCleanup) => {
  if (!container) return
  const observer = new ResizeObserver(() => {
    if (container.clientHeight && followsNewest) scrollToBottom()
  })
  observer.observe(container)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

const onMessagesScroll = async () => {
  const container = messagesContainer.value
  const channelId = props.channel.id
  if (!container?.clientHeight) return
  followsNewest = isNearBottom(container)

  if (container.scrollTop > TOP_SCROLL_THRESHOLD_PX) {
    return
  }

  if (isFetchingOlderMessages.value || chatStore.isLoadingMessagesForChannel(channelId)) {
    return
  }

  if (!chatStore.hasOlderMessagesForChannel(channelId)) {
    return
  }

  previousScrollHeight.value = container.scrollHeight
  olderMessagesFetchStartLength = chatStore.activeChannelMessages.length
  preserveScrollOnNextRender.value = true
  isFetchingOlderMessages.value = true
  const started = chatStore.loadOlderMessages(channelId)
  if (!started) {
    preserveScrollOnNextRender.value = false
    isFetchingOlderMessages.value = false
  }
}

watch(
  activeChannelEntries,
  async (newEntries, oldEntries) => {
    await nextTick()
    const container = messagesContainer.value
    if (!container) return

    if (preserveScrollOnNextRender.value) {
      if (chatStore.activeChannelMessages.length === olderMessagesFetchStartLength) {
        return
      }
      const heightDelta = container.scrollHeight - previousScrollHeight.value
      container.scrollTop += heightDelta
      preserveScrollOnNextRender.value = false
      isFetchingOlderMessages.value = false
      return
    }

    const newLength = countRenderedMessages(newEntries)
    const oldLength = countRenderedMessages(oldEntries)
    if (newLength <= oldLength) {
      return
    }

    // Messages can be higher than the distance that counts as near.
    if (oldLength === 0 || followsNewest || isNearBottom(container)) {
      scrollToBottom()
    }
  }
)

watch(
  () => chatStore.isLoadingMessagesForChannel(props.channel.id),
  (isLoading) => {
    if (!isLoading && isFetchingOlderMessages.value) {
      if (chatStore.activeChannelMessages.length === olderMessagesFetchStartLength) {
        isFetchingOlderMessages.value = false
        preserveScrollOnNextRender.value = false
      }
    }
  }
)

watch(() => props.channel.id, async () => {
  preserveScrollOnNextRender.value = false
  isFetchingOlderMessages.value = false
  olderMessagesFetchStartLength = chatStore.activeChannelMessages.length
  await nextTick()
  scrollToBottom()
}, { immediate: true })
</script>

<template>
  <main ref="messagesContainer" class="flex-1 overflow-y-auto p-4 sm:p-5 space-y-1.5 custom-scrollbar bg-radial-[ellipse_at_top] from-zinc-900/40 via-zinc-950 to-zinc-950" @scroll.passive="onMessagesScroll">
      <div v-if="isFetchingOlderMessages" class="text-center text-xs text-zinc-400 py-1 font-medium">Loading older messages...</div>
      <div v-if="chatStore.activeChannelMessages.length === 0" class="flex flex-col justify-end h-full pb-6">
        <div class="w-14 h-14 rounded-2xl bg-zinc-900 border border-white/5 flex items-center justify-center mb-4 shadow-xs">
          <span class="text-2xl text-zinc-400 font-medium">#</span>
        </div>
        <h1 class="text-2xl font-bold text-white mb-1.5 tracking-tight">Welcome to #{{ channel.name }}!</h1>
        <p v-if="historyHidden" class="text-zinc-400 text-sm">You cannot read older messages in this channel.</p>
        <p v-else class="text-zinc-400 text-sm">This is the start of the #{{ channel.name }} channel.</p>
      </div>

    <template v-for="entry in activeChannelEntries" :key="entry.key">
      <div v-if="entry.type === 'divider'" class="flex items-center gap-3 py-2">
        <hr class="flex-1 border-t border-white/10" />
        <span class="text-[11px] uppercase tracking-wide text-zinc-500 font-bold">{{ entry.label }}</span>
        <hr class="flex-1 border-t border-white/10" />
      </div>
      <MessageItem v-else :entry="entry" />
    </template>
  </main>
</template>
