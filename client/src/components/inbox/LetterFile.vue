<script setup lang="ts">
import { Download, Loader2, RotateCw } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useChatStore } from '../../stores/chat'
import { getFolderFileCategory } from '../../utils/chatViewCore'
import { getFileIcon } from '../../utils/fileIcons'
import { formatFileSize } from '../../utils/fileSize'
import { letterKey, type Letter } from '../../utils/inboxTypes'
import { saveFile } from '../../utils/saveFile'

const props = defineProps<{ letter: Letter }>()

/** Pictures up to this size load on their own. */
const AUTO_LOAD_BYTES = 10 * 1024 * 1024
const { inbox } = useChatStore()
const key = computed(() => letterKey(props.letter))
const file = computed(() => props.letter.file!)
const opened = computed(() => inbox.files.opened.get(key.value))
const isPicture = computed(() => !!props.letter.image || !!file.value.width)
/** What a player may show. Everything else is only saved. */
const isPlayable = computed(() => ['audio', 'video'].includes(getFolderFileCategory(file.value.name)))
const cannotPlay = ref(false)
const kind = computed(() => cannotPlay.value ? null : opened.value?.kind)
const isLoading = computed(() => !!opened.value && !opened.value.url && !opened.value.error)
const percent = computed(() => opened.value?.total ? Math.floor(opened.value.loaded / opened.value.total * 100) : 0)

const isExpired = computed(() => file.value.expires < Date.now())
const expiry = computed(() => `Can be loaded until ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(file.value.expires)}`)

let saveWhenReady = false
const save = () => {
  const url = opened.value?.url
  if (url) return saveFile(url, file.value.name)
  saveWhenReady = true
  inbox.files.open(key.value)
}
watch(() => opened.value?.url, (url) => {
  if (!url || !saveWhenReady) return
  saveWhenReady = false
  saveFile(url, file.value.name)
})
const load = () => inbox.files.open(key.value)

const root = ref<HTMLElement>()
// Only what comes into view.
watch(root, (element, _, onCleanup) => {
  if (!element || !isPicture.value || file.value.size > AUTO_LOAD_BYTES) return
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some(({ isIntersecting }) => isIntersecting)) return
    observer.disconnect()
    load()
  }, { rootMargin: '300px' })
  observer.observe(element)
  onCleanup(() => observer.disconnect())
})
onBeforeUnmount(() => inbox.files.release(key.value))
/** Keeps the place of a picture, so that nothing jumps when it arrives. */
const frame = computed(() => {
  const { width, height } = file.value
  if (!width || !height) return undefined
  const scale = Math.min(1, 420 / width, 320 / height)
  return { width: `${Math.round(width * scale)}px`, aspectRatio: `${width} / ${height}` }
})
</script>

<template>
  <div ref="root" class="my-1 max-w-[420px] space-y-2">
    <video v-if="kind === 'video'" :src="opened!.url" class="max-h-80 w-full rounded-lg bg-black" controls playsinline preload="metadata" @error="cannotPlay = true"></video>
    <audio v-else-if="kind === 'audio'" :src="opened!.url" class="w-full" controls preload="metadata" @error="cannotPlay = true"></audio>
    <a v-else-if="kind === 'image'" :href="opened!.url" :download="file.name" :title="`Save ${file.name}`" class="block w-fit max-w-full">
      <img :src="opened!.url" :alt="file.name" class="max-h-80 max-w-full rounded-lg object-contain" :style="frame" @error="cannotPlay = true" />
    </a>
    <img v-else-if="letter.image" :src="letter.image" :alt="`Small preview of ${file.name}`" class="max-h-80 max-w-full rounded-lg object-contain" :style="frame" />
    <div class="flex items-center gap-3 rounded-lg border border-white/10 bg-zinc-950/50 px-3 py-2">
      <component :is="getFileIcon(file.name)" class="h-5 w-5 shrink-0 text-indigo-300" />
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm text-zinc-200" :title="file.name">{{ file.name }}</p>
        <p v-if="opened?.error" class="text-xs text-red-300" role="alert">{{ opened.error }}</p>
        <p v-else class="text-xs text-zinc-500">{{ formatFileSize(file.size) }}<template v-if="isLoading && opened?.total"> · {{ percent }}%</template><template v-else-if="!opened?.url && !isExpired"> · {{ expiry }}</template></p>
      </div>
      <button v-if="isPlayable && !opened?.url && !isLoading && !opened?.error" type="button" class="rounded-md px-2 py-1.5 text-xs font-medium text-indigo-300 hover:bg-white/5 hover:text-white phone:py-2.5" @click="load">Play</button>
      <Loader2 v-if="isLoading" class="h-5 w-5 shrink-0 animate-spin text-zinc-400" aria-label="Loading" />
      <button v-else-if="opened?.error" type="button" class="rounded-md p-2 text-zinc-400 hover:bg-white/5 hover:text-white phone:p-3" aria-label="Try again" title="Try again" @click="load"><RotateCw class="h-4 w-4" /></button>
      <button v-else type="button" class="rounded-md p-2 text-zinc-400 hover:bg-white/5 hover:text-white phone:p-3" :aria-label="`Save ${file.name}`" title="Save" @click="save"><Download class="h-4 w-4" /></button>
    </div>
  </div>
</template>
