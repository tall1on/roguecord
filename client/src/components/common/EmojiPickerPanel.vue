<script lang="ts">
const loadPicker = () => import('vue3-twemoji-picker-final')

export function preloadEmojiPicker() {
  // A speculative load must not prevent a retry on open.
  void loadPicker().catch(() => {})
}
</script>

<script setup lang="ts">
import { computed, shallowRef, ref, watch, type Component } from 'vue'
import { useExpressionsStore } from '../../stores/expressions'
import { searchEmojis } from '../../utils/emojiWorkerClient'
import type { Expression } from '../../utils/expressions'
import { rankText } from '../../utils/textRank'

const props = defineProps<{
  open: boolean
  action?: 'Clear' | 'Close'
  /** Also offers the custom emoji of the open server, and a search. They are picked as `:name:`. */
  withCustom?: boolean
  /** Part of a dialog, which has a frame and a title already. */
  embedded?: boolean
}>()
const emit = defineEmits<{ action: []; select: [emoji: { i: string; custom?: Expression }] }>()
const expressions = useExpressionsStore()
const query = ref('')
const hasSearch = computed(() => props.withCustom || props.embedded)
const wanted = computed(() => hasSearch.value ? query.value.trim().replace(/^:|:$/g, '') : '')
const customEmojis = computed(() => {
  if (!props.withCustom) return []
  const name = wanted.value.toLowerCase()
  return !name ? expressions.emojis : expressions.emojis
    .map((emoji) => ({ emoji, rank: rankText(emoji.name.toLowerCase(), name) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ emoji }) => emoji)
})
// The browser would load the pictures of all of them at once, even with `loading="lazy"`, because the list is so low.
const PORTION = 48
const drawn = ref(PORTION)
const drawMore = ({ currentTarget }: Event) => {
  const list = currentTarget as HTMLElement
  if (drawn.value < customEmojis.value.length && list.scrollTop + list.clientHeight > list.scrollHeight - 100) drawn.value += PORTION
}
watch([wanted, () => props.open], () => { drawn.value = PORTION })
const found = shallowRef<{ emoji: string; name: string }[]>([])
const isSearching = ref(false)
const MAX_FOUND = 60
watch(wanted, async (text) => {
  if (!text) {
    found.value = []
    return
  }
  isSearching.value = true
  const result = await searchEmojis(text, MAX_FOUND).catch(() => [])
  if (wanted.value !== text) return
  found.value = result.map(({ emoji, names }) => ({ emoji, name: names[0] ?? emoji }))
  isSearching.value = false
})
watch(() => props.open, (open) => { if (!open) query.value = '' })
const pickCustom = (custom: Expression) => emit('select', { i: `:${custom.name}:`, custom })
const picker = shallowRef<Component>()
const failed = ref(false)
const options = {
  locals: 'en', native: true, hasGroupIcons: true, hasSearch: false,
  hasGroupNames: false, stickyGroupNames: false, hasSkinTones: true, recentRecords: true
}

async function load() {
  failed.value = false
  try {
    picker.value = (await loadPicker()).EmojiPicker
  } catch {
    failed.value = true
  }
}

watch(() => props.open, open => {
  if (open && !picker.value) void load()
}, { immediate: true })
</script>

<template>
  <div
    v-if="open || picker"
    role="dialog"
    aria-label="Pick an emoji"
    class="emoji-panel"
    :class="[embedded ? 'emoji-panel--embedded' : 'absolute z-20 overflow-hidden rounded-xl border border-white/10 bg-zinc-900 shadow-2xl', { 'emoji-panel--closed': !open }]"
  >
    <div v-if="!embedded" class="flex items-center justify-between px-3 pt-3 pb-1 text-xs">
      <span class="font-bold uppercase tracking-widest text-zinc-400">Pick an emoji</span>
      <button type="button" class="font-medium text-indigo-300 hover:text-white" @click="emit('action')">{{ action }}</button>
    </div>
    <div v-if="hasSearch" class="space-y-2 p-2 pb-1">
      <input v-model="query" type="search" placeholder="Search emoji" aria-label="Search emoji" class="w-full rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white placeholder:text-zinc-500 focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50" />
      <section v-if="customEmojis.length" aria-label="Emoji of this server">
        <h3 class="px-1 pb-1 text-xs text-zinc-400">This server</h3>
        <div class="emoji-grid custom-scrollbar max-h-30" @scroll.passive="drawMore">
          <button v-for="emoji in customEmojis.slice(0, drawn)" :key="emoji.id" type="button" :title="`:${emoji.name}:`" :aria-label="`:${emoji.name}:`" @click="pickCustom(emoji)">
            <img :src="emoji.url" alt="" loading="lazy" decoding="async" class="h-7 w-7 object-contain" />
          </button>
        </div>
      </section>
      <div v-if="wanted" class="found">
        <div class="emoji-grid custom-scrollbar max-h-full">
          <button v-for="{ emoji, name } in found" :key="emoji" type="button" :title="`:${name}:`" :aria-label="`:${name}:`" @click="emit('select', { i: emoji })">
            <span class="text-[1.375rem] leading-none">{{ emoji }}</span>
          </button>
        </div>
        <p v-if="!found.length && !customEmojis.length" class="p-3 text-center text-sm text-zinc-400" role="status">{{ isSearching ? 'Searching…' : 'No emoji has this name.' }}</p>
      </div>
    </div>
    <div v-show="!wanted" class="picker-content" :class="{ 'picker-content--low': hasSearch }">
      <component :is="picker" v-if="picker" :options="options" @select="emit('select', $event)" />
      <button v-else-if="failed" type="button" class="text-sm text-indigo-300" @click="load">Couldn't load emojis. Retry</button>
      <span v-else role="status" class="text-sm text-zinc-400">Loading emojis...</span>
    </div>
  </div>
</template>

<style scoped>
.emoji-panel {
  width: min(22rem, 100vw - 3rem);
}

.emoji-panel--embedded {
  width: 100%;
}

.emoji-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(2.25rem, 1fr));
  overflow-y: auto;
  overscroll-behavior: contain;
}

.emoji-grid button {
  display: grid;
  place-items: center;
  height: 2.375rem;
  border-radius: 0.5rem;
  content-visibility: auto;
}

.emoji-grid button:is(:hover, :focus-visible) {
  background: color-mix(in srgb, var(--color-white) 9%, transparent);
}

.found {
  height: min(19rem, 45vh);
}

/* Keep category offsets measurable when the library updates recents after selection. */
.emoji-panel--closed {
  visibility: hidden;
  height: 0;
  border: 0;
}

.picker-content {
  display: grid;
  place-items: center;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  height: min(24rem, 60vh);
}

.picker-content--low {
  height: min(19rem, 45vh);
}

.picker-content :deep(.emoji-picker) {
  width: 100%;
  height: 100%;
  padding: 0;
  line-height: 1;
}

.picker-content :deep(.emoji-header .emoji-groups .emoji-group) {
  flex: 1;
  padding: 0.5rem 0;
  text-align: center;
  border-radius: 0.5rem;
}

.picker-content :deep(.emoji-spacing),
.picker-content :deep(.emoji-header .emoji-groups .emoji-group .bottom-block) {
  display: none;
}

.picker-content :deep(.emoji-header .emoji-groups .emoji-group:has(.selected)) {
  background: rgb(99 102 241 / 0.24);
}

.picker-content :deep(.emoji-body) {
  min-height: 0;
  padding: 0 0.5rem;
  overscroll-behavior: contain;
  scrollbar-color: #52525b transparent;
}

.picker-content :deep(.emoji-body .emojis-wrap) {
  padding: 0.25rem 0;
}

.picker-content :deep(.emojis-wrap > div) {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(2.25rem, 1fr));
}

.picker-content :deep(.emoji-body .emojis-wrap .emoji-block) {
  display: grid;
  place-items: center;
  height: 2.375rem;
  padding: 0;
  border-radius: 0.5rem;
  font-size: 1.375rem;
  /* Drawing all of them at once would freeze the app for a moment. The size does not depend on what is inside. */
  content-visibility: auto;
}

.picker-content :deep(.emoji-body .emojis-wrap .emoji-block:hover),
.picker-content :deep(.emoji-header .emoji-groups .emoji-group:hover) {
  background: rgb(255 255 255 / 0.09);
}

.picker-content :deep(.emoji-footer) {
  flex: none;
  align-items: center;
  height: 3rem;
  border-color: rgb(255 255 255 / 0.08);
  background: rgb(9 9 11 / 0.35);
}

.picker-content :deep(.emoji-footer .footer-left) {
  min-width: 0;
}

.picker-content :deep(.emoji-footer .footer-left .emoji-desc) {
  color: #d4d4d8;
  font-size: 0.75rem;
  line-height: 1.5;
}

.picker-content :deep(.emoji-footer .footer-right .toggle-button-select) {
  border-color: #818cf8;
}
</style>
