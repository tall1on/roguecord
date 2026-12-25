<script setup lang="ts">
import { computed } from 'vue'
import { useWebRtcStore } from '../../stores/webrtc'
import { holdKeyOptions, voiceKeys } from '../../utils/holdKey'

const rtc = useWebRtcStore()
const rows = [
  { key: 'whisper', label: 'Whisper', hint: 'Only the people and channels you chose hear you.' },
  { key: 'priority', label: 'Priority speaker', hint: 'Others become quieter while you talk. Needs a role that allows it.' }
] as const
const talkKey = computed(() => rtc.usesTalkKey ? rtc.voiceSettings.key : '')
/** One key cannot do two things. */
const isUsed = (own: string, value: string) => value === talkKey.value || rows.some(({ key }) => key !== own && voiceKeys.value[key] === value)
</script>

<template>
  <section class="space-y-3 text-sm text-zinc-300">
    <h3 class="font-bold uppercase tracking-wider">Keys to hold</h3>
    <label v-for="row in rows" :key="row.key" class="flex items-center justify-between gap-3">
      <span class="min-w-0">{{ row.label }}<span class="mt-0.5 block text-xs text-zinc-500">{{ row.hint }}</span></span>
      <select v-model="voiceKeys[row.key]" class="shrink-0 rounded-lg bg-zinc-900 p-2 ring-1 ring-white/10">
        <option value="">None</option>
        <option v-for="option in holdKeyOptions" :key="option.value" :value="option.value" :disabled="isUsed(row.key, option.value)">{{ option.label }}</option>
      </select>
    </label>
    <p class="text-xs text-zinc-500">Keys work while RogueCord is focused, outside of text fields.</p>
  </section>
</template>
