<script lang="ts">
const loadPicker = () => import('vue3-twemoji-picker-final')

export function preloadEmojiPicker() {
  // A speculative load must not prevent a retry on open.
  void loadPicker().catch(() => {})
}
</script>

<script setup lang="ts">
import { shallowRef, ref, watch, type Component } from 'vue'

const props = defineProps<{ open: boolean; action: 'Clear' | 'Close' }>()
const emit = defineEmits<{ action: []; select: [emoji: { i: string }] }>()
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
    class="emoji-panel absolute z-20 overflow-hidden rounded-xl border border-white/10 bg-zinc-900 shadow-2xl"
    :class="{ 'emoji-panel--closed': !open }"
  >
    <div class="flex items-center justify-between px-3 pt-3 pb-1 text-xs">
      <span class="font-bold uppercase tracking-widest text-zinc-400">Pick an emoji</span>
      <button type="button" class="font-medium text-indigo-300 hover:text-white" @click="emit('action')">{{ action }}</button>
    </div>
    <div class="picker-content">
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
