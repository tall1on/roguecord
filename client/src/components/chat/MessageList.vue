<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowDown, MessageSquareText } from 'lucide-vue-next'
import { useMessageEntries } from '../../composables/useMessageEntries'
import { useChatStore, type Channel } from '../../stores/chat'
import { navigationNotice, returnToNewest, scrollTarget, setReadingPosition } from '../../ui/messageNavigation'
import MessageItem from './MessageItem.vue'

const props = defineProps<{ channel: Channel }>()

const LOAD_DISTANCE_PX = 300
const FOLLOW_DISTANCE_PX = 60
const HIGHLIGHT_MS = 2500

const chatStore = useChatStore()
const historyHidden = computed(() => !chatStore.canInChannel(props.channel.id, 'read_message_history'))
const container = ref<HTMLElement | null>(null)
const content = ref<HTMLElement | null>(null)
const currentTimeMs = ref(Date.now())
let currentTimeRefreshTimer: ReturnType<typeof window.setInterval> | null = null

const refreshCurrentTime = () => {
  currentTimeMs.value = Date.now()
}

onMounted(() => {
  currentTimeRefreshTimer = window.setInterval(refreshCurrentTime, 60_000)
  document.addEventListener('visibilitychange', refreshCurrentTime)
  window.addEventListener('focus', refreshCurrentTime)
})

onBeforeUnmount(() => {
  if (currentTimeRefreshTimer !== null) window.clearInterval(currentTimeRefreshTimer)
  document.removeEventListener('visibilitychange', refreshCurrentTime)
  window.removeEventListener('focus', refreshCurrentTime)
  window.clearTimeout(highlightTimer)
  setReadingPosition(null)
})

const entries = useMessageEntries(() => props.channel.id, () => chatStore.activeChannelMessages, () => currentTimeMs.value)
const messagesById = computed(() => new Map(chatStore.activeChannelMessages.map((message) => [message.id, message])))

/*
 * The scroll position is kept here and not by the browser, because Safari cannot and others stop at the very top.
 * Either the list stays at its end, or the first messages in view stay where they are.
 */
type Anchor = { id: string; offset: number }
const followsNewest = ref(true)
let anchors: Anchor[] = []
/** After a jump, the message stays in place while images around it load, until somebody scrolls. */
let heldAnchor: Anchor | null = null
const highlightedId = ref<string | null>(null)
let highlightTimer: number | undefined
const loading = ref<'older' | 'newer' | null>(null)

const hasNewer = computed(() => chatStore.hasNewerMessagesForChannel(props.channel.id))
const missed = computed(() => chatStore.missedMessagesOfChannel(props.channel.id))

const messageElement = (id: string) => content.value?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`) ?? null
const offsetOf = (element: HTMLElement) => element.getBoundingClientRect().top - container.value!.getBoundingClientRect().top

const rememberPosition = () => {
  const box = container.value
  if (!box || !content.value) return
  followsNewest.value = !hasNewer.value && box.scrollHeight - box.scrollTop - box.clientHeight <= FOLLOW_DISTANCE_PX
  const elements = content.value.querySelectorAll<HTMLElement>('[data-message-id]')
  let first = 0
  for (let end = elements.length; first < end;) {
    const middle = (first + end) >> 1
    const element = elements[middle]!
    if (offsetOf(element) + element.offsetHeight > 0) end = middle
    else first = middle + 1
  }
  // Several, because the first one can be deleted.
  anchors = Array.from(elements).slice(first, first + 8).map((element) => ({ id: element.dataset.messageId!, offset: offsetOf(element) }))
  setReadingPosition(followsNewest.value || !anchors[0] ? null : { channelId: props.channel.id, messageId: anchors[0].id })
}

const keepPosition = () => {
  const box = container.value
  if (!box?.clientHeight) return
  if (heldAnchor || !followsNewest.value) {
    for (const anchor of heldAnchor ? [heldAnchor, ...anchors] : anchors) {
      const element = messageElement(anchor.id)
      if (!element) continue
      const moved = offsetOf(element) - anchor.offset
      if (Math.abs(moved) >= 1) box.scrollTop += moved
      break
    }
  } else {
    box.scrollTop = box.scrollHeight
  }
}

const loadMore = () => {
  const box = container.value
  const channelId = props.channel.id
  if (!box?.clientHeight || chatStore.isLoadingMessagesForChannel(channelId)) return
  if (box.scrollTop <= LOAD_DISTANCE_PX && chatStore.loadOlderMessages(channelId)) loading.value = 'older'
  else if (box.scrollHeight - box.scrollTop - box.clientHeight <= LOAD_DISTANCE_PX && chatStore.loadNewerMessages(channelId)) loading.value = 'newer'
}

const onScroll = () => {
  // On phones the list is hidden behind the channel list.
  if (!container.value?.clientHeight) return
  rememberPosition()
  loadMore()
}
const release = () => { heldAnchor = null }

const followTarget = () => {
  const target = scrollTarget.value
  const box = container.value
  if (!box?.clientHeight || target?.channelId !== props.channel.id) return
  if (!target.messageId) {
    scrollTarget.value = null
    release()
    followsNewest.value = true
    return keepPosition()
  }
  const element = messageElement(target.messageId)
  if (!element) return
  scrollTarget.value = null
  box.scrollTop += offsetOf(element) - Math.max(16, (box.clientHeight - element.offsetHeight) / 2)
  rememberPosition()
  heldAnchor = { id: target.messageId, offset: offsetOf(element) }
  if (!target.highlight) return
  highlightedId.value = target.messageId
  window.clearTimeout(highlightTimer)
  highlightTimer = window.setTimeout(() => { highlightedId.value = null }, HIGHLIGHT_MS)
}

// Before the new channel is rendered.
watch(() => props.channel.id, () => {
  followsNewest.value = true
  anchors = []
  loading.value = null
  highlightedId.value = null
  release()
  setReadingPosition(null)
})

watch(entries, () => {
  keepPosition()
  followTarget()
  if (container.value?.clientHeight) rememberPosition()
  loadMore()
}, { flush: 'post' })
watch(scrollTarget, () => void nextTick(followTarget), { immediate: true })
watch(() => chatStore.isLoadingMessagesForChannel(props.channel.id), (isLoading) => { if (!isLoading) loading.value = null })

// Images load, embeds appear, the on-screen keyboard shrinks the list, and on phones it is shown again.
watch([container, content], ([box, inner], _, onCleanup) => {
  if (!box || !inner) return
  const observer = new ResizeObserver(() => {
    keepPosition()
    followTarget()
  })
  observer.observe(box)
  observer.observe(inner)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })
</script>

<template>
  <div class="relative flex min-h-0 flex-1 flex-col">
    <main
      ref="container"
      class="flex-1 overflow-y-auto p-4 sm:p-5 custom-scrollbar bg-radial-[ellipse_at_top] from-zinc-900/40 via-zinc-950 to-zinc-950 [overflow-anchor:none]"
      @scroll.passive="onScroll"
      @wheel.passive="release"
      @touchstart.passive="release"
      @pointerdown.passive="release"
      @keydown="release"
    >
      <div ref="content" class="space-y-1.5" :class="chatStore.activeChannelMessages.length ? '' : 'h-full'">
        <div v-if="chatStore.activeChannelMessages.length === 0" class="flex flex-col justify-end h-full pb-6">
          <div class="w-14 h-14 rounded-2xl bg-zinc-900 border border-white/5 flex items-center justify-center mb-4 shadow-xs">
            <span class="text-2xl text-zinc-400 font-medium"><MessageSquareText v-if="channel.type === 'thread'" class="h-6 w-6" /><template v-else>#</template></span>
          </div>
          <h1 class="text-2xl font-bold text-white mb-1.5 tracking-tight">{{ channel.type === 'thread' ? channel.name : `Welcome to #${channel.name}!` }}</h1>
          <p v-if="historyHidden" class="text-zinc-400 text-sm">You cannot read older messages in this channel.</p>
          <p v-else class="text-zinc-400 text-sm">{{ channel.type === 'thread' ? 'Nobody has written here yet.' : `This is the start of the #${channel.name} channel.` }}</p>
        </div>

        <template v-for="entry in entries" :key="entry.key">
          <div v-if="entry.type === 'divider'" class="flex items-center gap-3 py-2">
            <hr class="flex-1 border-t border-white/10" />
            <span class="text-[11px] uppercase tracking-wide text-zinc-500 font-bold">{{ entry.label }}</span>
            <hr class="flex-1 border-t border-white/10" />
          </div>
          <MessageItem v-else :entry="entry" :message="messagesById.get(entry.messageId)" :highlighted="highlightedId === entry.messageId" />
        </template>
      </div>
    </main>

    <p v-if="loading" class="pointer-events-none absolute inset-x-0 text-center text-xs font-medium text-zinc-300" :class="loading === 'older' ? 'top-2' : 'bottom-2'" role="status">
      <span class="rounded-full border border-white/10 bg-zinc-900/95 px-3 py-1 shadow-lg">Loading {{ loading }} messages...</span>
    </p>
    <div class="pointer-events-none absolute inset-x-0 bottom-5 flex flex-col items-center gap-2 px-4">
      <p v-if="navigationNotice" class="rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-center text-xs font-medium text-zinc-200 shadow-lg" role="status">{{ navigationNotice }}</p>
      <button
        v-if="chatStore.activeChannelMessages.length && (hasNewer || !followsNewest)"
        type="button"
        class="pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/10 bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg transition-colors hover:bg-indigo-500 phone:py-2.5"
        @click="returnToNewest(channel.id)"
      >
        <ArrowDown class="h-3.5 w-3.5" />
        Jump to newest<template v-if="missed"> · {{ missed }} new</template>
      </button>
    </div>
  </div>
</template>
