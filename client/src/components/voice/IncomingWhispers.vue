<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { Ear } from 'lucide-vue-next'
import AppAvatar from '../common/AppAvatar.vue'
import { useWhisperStore } from '../../stores/whisper'

const whisper = useWhisperStore()
const box = ref<HTMLElement | null>(null)
const show = async () => {
  await nextTick()
  if (whisper.incoming.size) box.value?.showPopover()
  else box.value?.hidePopover()
}
onMounted(show)
watch(() => whisper.incoming.size > 0, show)
</script>

<template>
  <div ref="box" popover="manual" class="pointer-events-none fixed inset-x-0 bottom-auto top-20 m-0 mx-auto w-[min(24rem,calc(100vw-2rem))] space-y-2 overflow-visible bg-transparent p-0" role="status">
    <div v-for="entry in whisper.incoming.values()" :key="entry.userId" class="pointer-events-auto flex items-center gap-3 rounded-xl border border-indigo-400/30 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 shadow-2xl transition-opacity" :class="entry.active ? '' : 'opacity-70'">
      <AppAvatar :src="entry.avatarUrl" :fallback="entry.username" wrapper-class="h-7 w-7 shrink-0 rounded-full bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs font-bold" image-class="h-full w-full rounded-full object-cover" />
      <Ear class="h-4 w-4 shrink-0 text-indigo-300" />
      <span class="min-w-0 flex-1 truncate"><b>{{ entry.username }}</b> {{ entry.active ? 'whispers to you' : 'whispered to you' }}</span>
      <button type="button" class="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/10 phone:min-h-11" :aria-label="`Block whispers of ${entry.username}`" @click="whisper.setBlocked(entry.userId, true)">Block</button>
    </div>
  </div>
</template>
