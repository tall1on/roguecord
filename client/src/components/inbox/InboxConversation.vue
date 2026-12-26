<script setup lang="ts">
import { AtSign, Users } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useInboxPeople } from '../../composables/useInboxPeople'
import { letterKey } from '../../utils/inboxTypes'
import InboxComposer from './InboxComposer.vue'
import InboxLetter from './InboxLetter.vue'

/** The messages of one conversation and the field below. `shown` is false while a phone shows something else. */
const props = defineProps<{ thread: string; title: string; shown: boolean }>()
const { me, inbox } = useInboxPeople()

const PAGE = 60
const group = computed(() => props.thread.split(':').length > 2)
const all = computed(() => inbox.threads.get(props.thread)?.items ?? [])
/** Long conversations start with the newest messages. */
const limit = ref(PAGE)
const messages = computed(() => all.value.slice(-limit.value))
const log = ref<HTMLElement>()
const composer = ref<InstanceType<typeof InboxComposer>>()
const highlighted = ref('')

watch(messages, (list) => {
  const quoted = list.flatMap(({ reply }) => inbox.find(reply) ?? [])
  inbox.prepareTexts([...list, ...quoted])
}, { immediate: true })

const showOlder = async (count = PAGE) => {
  const element = log.value
  if (!element || limit.value >= all.value.length) return
  const { scrollHeight, scrollTop } = element
  limit.value += count
  await nextTick()
  element.scrollTop = scrollTop + element.scrollHeight - scrollHeight
}
const onScroll = () => { if (log.value && log.value.scrollTop < 200) void showOlder() }

let highlightTimer: ReturnType<typeof setTimeout> | undefined
const jump = async (key: string) => {
  const index = all.value.findIndex((letter) => letterKey(letter) === key)
  if (index < 0) return
  const missing = all.value.length - limit.value - index
  if (missing > 0) await showOlder(missing + 10)
  log.value?.querySelector(`[data-letter="${key}"]`)?.scrollIntoView({ block: 'center' })
  highlighted.value = key
  clearTimeout(highlightTimer)
  highlightTimer = setTimeout(() => { highlighted.value = '' }, 1800)
}

// A message counts as read when it was in view of somebody who looks at the app.
const visible = new Set<Element>()
const markRead = () => {
  inbox.readThread = props.shown && !document.hidden ? props.thread : ''
  if (!document.hasFocus() || document.hidden || !log.value?.clientHeight) return
  for (const element of visible) {
    const key = element.getAttribute('data-letter')
    if (key && inbox.letters.get(key)?.read === false) inbox.submit({ type: 'read', key })
  }
}
const observer = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (entry.isIntersecting) visible.add(entry.target)
    else visible.delete(entry.target)
  }
  markRead()
})
onMounted(() => {
  window.addEventListener('focus', markRead)
  document.addEventListener('visibilitychange', markRead)
})
onBeforeUnmount(() => {
  observer.disconnect()
  clearTimeout(highlightTimer)
  window.removeEventListener('focus', markRead)
  document.removeEventListener('visibilitychange', markRead)
  inbox.readThread = ''
})

let followsNewest = true
/** Pictures and texts grow after they were added. */
const grown = new ResizeObserver(() => { if (followsNewest && log.value) log.value.scrollTop = log.value.scrollHeight })
const content = ref<HTMLElement>()
watch(content, (element, _, onCleanup) => {
  if (!element) return
  grown.observe(element)
  onCleanup(() => grown.unobserve(element))
})
const rememberPosition = () => {
  const element = log.value
  if (element?.clientHeight) followsNewest = element.scrollHeight - element.scrollTop - element.clientHeight < 80
}
onBeforeUnmount(() => grown.disconnect())

watch(() => props.thread, () => {
  limit.value = PAGE
  highlighted.value = ''
}, { flush: 'sync' })
watch([() => props.thread, () => messages.value.length, () => all.value.at(-1), () => props.shown], async ([thread, , newest], previous) => {
  if (thread !== previous?.[0] || !previous?.[3] || (newest !== previous?.[2] && newest?.sender === me.value)) followsNewest = true
  observer.disconnect()
  visible.clear()
  await nextTick()
  if (!log.value) return
  if (followsNewest) log.value.scrollTop = log.value.scrollHeight
  log.value.querySelectorAll('[data-letter]').forEach((element) => observer.observe(element))
}, { immediate: true })

defineExpose({ focus: () => composer.value?.focus() })
</script>

<template>
  <section class="flex min-w-0 flex-1 flex-col">
    <div ref="log" class="custom-scrollbar min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]" role="log" aria-label="Private messages" @scroll.passive="rememberPosition(); onScroll()">
      <div ref="content" class="flex min-h-full flex-col justify-end py-4">
        <button v-if="messages.length < all.length" type="button" class="mx-auto mb-2 rounded-lg px-4 py-2 text-xs font-medium text-indigo-300 hover:bg-white/5" @click="showOlder()">Show older messages</button>
        <div v-else class="mx-4 mb-2 border-b border-white/5 py-5 sm:mx-6">
          <div class="mb-3 grid size-14 place-items-center rounded-full bg-indigo-500/15 text-indigo-300"><component :is="group ? Users : AtSign" :size="28" /></div>
          <h3 class="break-words text-2xl font-bold">{{ title }}</h3>
          <p class="mt-1 text-xs leading-5 text-zinc-400">End-to-end encrypted. Each registered device gets its own copy. The server keeps encrypted copies until delivery or removal from the server.</p>
        </div>
        <InboxLetter v-for="letter in messages" :key="letterKey(letter)" :letter="letter" :highlighted="highlighted === letterKey(letter)" @jump="jump" />
      </div>
    </div>
    <InboxComposer ref="composer" :thread="thread" :title="title" />
  </section>
</template>
