<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Music } from 'lucide-vue-next'
import { useExpressionsStore } from '../../stores/expressions'
import { useSoundboardStore } from '../../stores/soundboard'
import { rankText } from '../../utils/textRank'
import DialogFrame from '../ui/DialogFrame.vue'
import SoundboardVolume from './SoundboardVolume.vue'

const emit = defineEmits<{ close: [] }>()
const expressions = useExpressionsStore()
const soundboard = useSoundboardStore()
const query = ref('')
const SEARCH_FROM = 9

const shown = computed(() => {
  const wanted = query.value.trim().toLowerCase()
  return !wanted ? expressions.callSounds : expressions.callSounds
    .map((sound) => ({ sound, rank: rankText(sound.name.toLowerCase(), wanted) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ sound }) => sound)
})
// The call ended, or the right is gone.
watch(() => soundboard.canPlay, (can) => { if (!can) emit('close') })
</script>

<template>
  <DialogFrame title="Soundboard" description="Everybody in the call hears what you play." width="w-[32rem]" @close="emit('close')">
    <div class="space-y-5">
      <input v-if="expressions.callSounds.length >= SEARCH_FROM" v-model="query" type="search" placeholder="Search sounds" aria-label="Search sounds" class="w-full rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-sm text-white placeholder:text-zinc-500 focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50" />
      <div class="grid grid-cols-3 gap-2 phone:grid-cols-2">
        <button
          v-for="sound in shown"
          :key="sound.id"
          type="button"
          class="flex min-h-11 min-w-0 items-center gap-2 rounded-lg bg-zinc-800 px-3 py-2 text-left text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-700 hover:text-white active:bg-indigo-600 active:text-white"
          :title="sound.name"
          @click="soundboard.play(sound.id)"
        >
          <span v-if="sound.emoji" v-twemoji="sound.emoji" class="inline-flex shrink-0 text-base leading-none" aria-hidden="true"></span>
          <Music v-else class="h-4 w-4 shrink-0 text-zinc-500" />
          <span class="min-w-0 truncate">{{ sound.name }}</span>
        </button>
      </div>
      <p v-if="!shown.length" class="text-center text-sm text-zinc-400" role="status">No sound has this name.</p>
      <p class="min-h-5 truncate text-sm text-indigo-300" role="status">{{ soundboard.latest ? `${soundboard.latest.by} played ${soundboard.latest.name}` : '' }}</p>
      <SoundboardVolume class="border-t border-white/5 pt-5" />
    </div>
    <template #actions>
      <button type="button" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500" @click="emit('close')">Done</button>
    </template>
  </DialogFrame>
</template>
