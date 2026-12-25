<script setup lang="ts">
import { soundboardMuted, soundboardVolume } from '../../stores/soundboard'
import SettingsSwitch from '../settings/user/SettingsSwitch.vue'
</script>

<template>
  <div class="space-y-4">
    <label class="block text-xs font-medium text-zinc-400" :class="{ 'opacity-50': soundboardMuted }">
      <span class="mb-2 flex items-center justify-between"><span>Soundboard volume</span><span class="tabular-nums text-white">{{ soundboardVolume }}%</span></span>
      <input v-model.number="soundboardVolume" type="range" min="0" max="100" step="1" :disabled="soundboardMuted" class="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-indigo-500" />
    </label>
    <SettingsSwitch v-model="soundboardMuted" label="Mute the soundboard" description="You do not hear the sounds that are played in calls." />
  </div>
</template>
