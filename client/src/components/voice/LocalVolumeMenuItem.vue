<script setup lang="ts">
import { computed } from 'vue'
import { useWebRtcStore } from '../../stores/webrtc'
import type { MenuTargets } from '../../ui/menus'

const props = defineProps<{ target: MenuTargets['member'] }>()
const webrtcStore = useWebRtcStore()
const percent = computed(() => Math.round(webrtcStore.getVoiceParticipantVolume(props.target.user.id) * 100))
const setVolume = (event: Event) => webrtcStore.setVoiceParticipantVolume(props.target.user.id, Number((event.target as HTMLInputElement).value) / 100)
</script>

<template>
  <label class="block px-2 py-2">
    <span class="mb-2 flex items-center justify-between text-[11px]">
      <span class="font-bold uppercase tracking-wider text-zinc-500">User volume</span>
      <span class="font-semibold tabular-nums text-zinc-300">{{ percent }}%</span>
    </span>
    <input class="w-full accent-indigo-500" type="range" min="0" max="200" step="1" :value="percent" @input="setVolume" />
  </label>
</template>
