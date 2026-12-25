<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Sticker } from 'lucide-vue-next'
import type { Channel } from '../../stores/chat'
import { useComposerStore } from '../../stores/composer'
import { useExpressionsStore } from '../../stores/expressions'
import { useSlowmodeStore } from '../../stores/slowmode'
import type { Expression } from '../../utils/expressions'
import { rankText } from '../../utils/textRank'

/** Sends stickers, which are messages of their own. Only there if the server has some. */
const props = defineProps<{ channel: Channel; disabled: boolean }>()

const composer = useComposerStore()
const expressions = useExpressionsStore()
const slowmode = useSlowmodeStore()
const root = ref<HTMLElement | null>(null)
const button = ref<HTMLButtonElement | null>(null)
const open = ref(false)
const sending = ref(false)
const query = ref('')
const SEARCH_FROM = 9

const shown = computed(() => {
  const wanted = query.value.trim().toLowerCase()
  return !wanted ? expressions.stickers : expressions.stickers
    .map((sticker) => ({ sticker, rank: sticker.emoji === query.value.trim() ? 0 : rankText(sticker.name.toLowerCase(), wanted) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ sticker }) => sticker)
})
const waits = computed(() => slowmode.remaining(props.channel) > 0)

const close = () => {
  open.value = false
  query.value = ''
}
const closeByKey = () => {
  close()
  button.value?.focus()
}
watch([() => props.channel.id, () => props.disabled], close)

const send = async (sticker: Expression) => {
  if (sending.value || waits.value) return
  const { id } = props.channel
  const draft = composer.getDraft(id)
  sending.value = true
  draft.error = ''
  try {
    await expressions.sendSticker(id, sticker.id, draft.replyTo?.id ?? null)
    draft.replyTo = null
    close()
  } catch (error) {
    draft.error = `Sticker not sent: ${error instanceof Error ? error.message : 'unknown error'}`
  } finally {
    sending.value = false
  }
}

const closeFromOutside = (event: PointerEvent) => {
  if (open.value && !root.value?.contains(event.target as Node)) close()
}
onMounted(() => document.addEventListener('pointerdown', closeFromOutside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeFromOutside))
</script>

<template>
  <div v-if="expressions.stickers.length" ref="root" class="relative shrink-0 phone:static" @keydown.esc.stop="closeByKey">
    <button
      ref="button"
      type="button"
      class="grid h-8 w-8 place-items-center rounded-full bg-zinc-800/80 text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-white disabled:opacity-50 phone:h-9 phone:w-9"
      :disabled="disabled"
      :aria-expanded="open"
      aria-haspopup="dialog"
      aria-label="Send a sticker"
      title="Send a sticker"
      @click="open ? close() : open = true"
    >
      <Sticker class="h-4 w-4" />
    </button>
    <div v-if="open" role="dialog" aria-label="Send a sticker" class="absolute bottom-full right-0 z-20 mb-3 w-[min(22rem,calc(100vw-3rem))] rounded-xl border border-white/10 bg-zinc-900 shadow-2xl">
      <div class="flex items-center justify-between px-3 pb-1 pt-3 text-xs">
        <span class="font-bold uppercase tracking-widest text-zinc-400">Send a sticker</span>
        <button type="button" class="font-medium text-indigo-300 hover:text-white" @click="closeByKey">Close</button>
      </div>
      <p v-if="waits" class="px-3 pb-1 text-xs text-amber-300" role="status">Slowmode is on. Wait before you send another message.</p>
      <div v-if="expressions.stickers.length >= SEARCH_FROM" class="px-2 pt-1">
        <input v-model="query" type="search" placeholder="Search stickers" aria-label="Search stickers" class="w-full rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white placeholder:text-zinc-500 focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50" />
      </div>
      <div class="custom-scrollbar grid max-h-[min(22rem,50vh)] grid-cols-3 gap-1 overflow-y-auto p-2">
        <button
          v-for="sticker in shown"
          :key="sticker.id"
          type="button"
          class="aspect-square min-w-0 rounded-lg p-2 transition-colors hover:bg-zinc-800 focus-visible:bg-zinc-800 disabled:opacity-50"
          :disabled="sending || waits"
          :title="sticker.name"
          :aria-label="`Send the sticker ${sticker.name}`"
          @click="send(sticker)"
        >
          <img :src="sticker.url" alt="" loading="lazy" decoding="async" class="h-full w-full object-contain" />
        </button>
        <p v-if="!shown.length" class="col-span-3 p-3 text-center text-sm text-zinc-400" role="status">No sticker has this name.</p>
      </div>
    </div>
  </div>
</template>
