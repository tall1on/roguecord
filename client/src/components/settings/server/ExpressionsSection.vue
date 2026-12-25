<script setup lang="ts">
import { computed, ref } from 'vue'
import { Loader2, Upload, X } from 'lucide-vue-next'
import { useExpressionUploads } from '../../../composables/useExpressionUploads'
import { useFileDrop } from '../../../composables/useFileDrop'
import { useExpressionsStore } from '../../../stores/expressions'
import { EXPRESSION_KINDS, EXPRESSION_LABELS, EXPRESSION_RULES, type ExpressionKind, MAX_SOUND_SECONDS } from '../../../utils/expressions'
import ExpressionRow from './ExpressionRow.vue'

const expressions = useExpressionsStore()
const { uploads, isWorking, add, close } = useExpressionUploads()
const kind = ref<ExpressionKind>('emoji')
const input = ref<HTMLInputElement | null>(null)
const dropProblem = ref('')

const tabs: Record<ExpressionKind, { title: string; help: string; accept: string }> = {
  emoji: {
    title: 'Emoji', accept: 'image/png,image/jpeg,image/webp,image/gif',
    help: 'Write them as :name: in messages, or use them as reactions. PNG, JPG, WebP or GIF. Large pictures are made smaller, animated ones can have up to 256 KB.'
  },
  sticker: {
    title: 'Stickers', accept: 'image/png,image/jpeg,image/webp,image/gif',
    help: 'Larger pictures that are sent as a message of their own. PNG, JPG, WebP or GIF. Animated ones can have up to 512 KB and 640 pixels.'
  },
  sound: {
    title: 'Sounds', accept: 'audio/*,.mp3,.ogg,.wav,.webm',
    help: `For the soundboard in voice channels. MP3, OGG, WAV or WebM. Sounds are cut after ${MAX_SOUND_SECONDS} seconds.`
  }
}
const lists = computed(() => ({ emoji: expressions.emojis, sticker: expressions.stickers, sound: expressions.sounds }))
const entries = computed(() => lists.value[kind.value])
const shownUploads = computed(() => uploads.filter((entry) => entry.kind === kind.value))
const limit = computed(() => EXPRESSION_RULES[kind.value].count)
const left = computed(() => Math.max(0, limit.value - entries.value.length))

const upload = (files: File[]) => {
  dropProblem.value = ''
  void add(kind.value, files)
}
const onPicked = () => {
  upload([...input.value?.files ?? []])
  if (input.value) input.value.value = ''
}
const isDragging = useFileDrop({
  isAllowed: () => left.value > 0,
  onFiles: upload,
  onFolders: () => { dropProblem.value = 'Folders cannot be uploaded, only files.' }
})

const moveTab = (event: KeyboardEvent, step: number) => {
  const next = EXPRESSION_KINDS[(EXPRESSION_KINDS.indexOf(kind.value) + step + EXPRESSION_KINDS.length) % EXPRESSION_KINDS.length]!
  kind.value = next
  ;(event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-kind="${next}"]`)?.focus()
}
</script>

<template>
  <div class="max-w-3xl space-y-5 pb-6">
    <div role="tablist" aria-label="What to manage" class="flex gap-1 rounded-xl border border-white/5 bg-zinc-900 p-1" @keydown.right.prevent="moveTab($event, 1)" @keydown.left.prevent="moveTab($event, -1)">
      <button
        v-for="tab in EXPRESSION_KINDS"
        :key="tab"
        type="button"
        role="tab"
        :data-kind="tab"
        :aria-selected="tab === kind"
        :tabindex="tab === kind ? 0 : -1"
        class="min-w-0 flex-1 truncate rounded-lg px-3 py-2 text-sm font-medium transition-colors"
        :class="tab === kind ? 'bg-indigo-500/20 text-white' : 'text-zinc-400 hover:text-white'"
        @click="kind = tab"
      >{{ tabs[tab].title }} <span class="text-xs tabular-nums text-zinc-500">{{ lists[tab].length }}</span></button>
    </div>

    <div role="tabpanel" :aria-label="tabs[kind].title" class="rounded-xl border bg-zinc-900 p-5 shadow-xs phone:p-4" :class="isDragging ? 'border-indigo-400' : 'border-white/5'">
      <p class="text-sm text-zinc-400">{{ tabs[kind].help }}</p>
      <div class="mt-4 flex flex-wrap items-center gap-3">
        <input ref="input" type="file" multiple class="hidden" :accept="tabs[kind].accept" @change="onPicked" />
        <button type="button" class="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50" :disabled="!left" @click="input?.click()">
          <Upload class="h-4 w-4" />Upload {{ EXPRESSION_LABELS[kind].many }}
        </button>
        <span class="text-xs text-zinc-500">{{ left ? `${left} of ${limit} left. You can also drop files here.` : `All ${limit} are used. Delete some to upload more.` }}</span>
      </div>
      <p v-if="dropProblem" class="mt-2 text-xs text-red-400" role="alert">{{ dropProblem }}</p>

      <ul v-if="shownUploads.length" class="mt-4 space-y-1.5" aria-label="Uploads" aria-live="polite" :aria-busy="isWorking">
        <li v-for="entry in shownUploads" :key="entry.id" class="flex items-center gap-3 rounded-lg bg-zinc-950 px-3 py-2 text-xs">
          <span class="min-w-0 flex-1 truncate text-zinc-300">{{ entry.fileName }}</span>
          <template v-if="entry.message">
            <span class="min-w-0 max-w-[60%] break-words text-right" :class="entry.state === 'failed' ? 'text-red-400' : 'text-amber-300'">{{ entry.message }}</span>
            <button type="button" class="-m-1 shrink-0 rounded-sm p-1 text-zinc-500 hover:text-white" :aria-label="`Close the message about ${entry.fileName}`" @click="close(entry.id)"><X class="h-3.5 w-3.5" /></button>
          </template>
          <Loader2 v-else-if="entry.state === 'working'" class="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-300" aria-label="Uploading" />
          <span v-else class="shrink-0 text-zinc-500">Waiting</span>
        </li>
      </ul>

      <ul v-if="entries.length" class="mt-4 divide-y divide-white/5 border-t border-white/5">
        <ExpressionRow v-for="entry in entries" :key="entry.id" :entry="entry" />
      </ul>
      <p v-else class="mt-6 text-center text-sm text-zinc-500">This server has no {{ EXPRESSION_LABELS[kind].many }} yet.</p>
    </div>
  </div>
</template>
