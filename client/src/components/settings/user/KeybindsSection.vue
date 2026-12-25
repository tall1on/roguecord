<script setup lang="ts">
import { computed } from 'vue'
import { refusedGlobalKeys } from '../../../features/keybinds'
import { globalKeybinds, useKeybindsStore } from '../../../stores/keybinds'
import { useWebRtcStore } from '../../../stores/webrtc'
import { isTauri } from '../../../utils/isTauri'
import { blocksTyping, KEYBINDS, toGlobalShortcut, type KeybindAction } from '../../../utils/keybinds'
import KeybindInput from '../../access/KeybindInput.vue'
import SettingsSwitch from './SettingsSwitch.vue'

const keybinds = useKeybindsStore()
const webrtc = useWebRtcStore()
const isDesktop = isTauri()
const labels = Object.fromEntries(KEYBINDS.map(({ id, label }) => [id, label])) as Record<KeybindAction, string>

const rows = computed(() => KEYBINDS.map((entry) => {
  const binding = keybinds.bindings[entry.id]
  const conflicts = keybinds.conflictsOf(entry.id)
  const notes: string[] = []
  if (entry.id === 'pushToTalk' && webrtc.voiceSettings.mode !== 'Push to talk') notes.push('Only used with the input mode Push to talk (Audio & Voice).')
  if (isDesktop && globalKeybinds.value && entry.global && binding) {
    if (!toGlobalShortcut(binding)) notes.push('Ctrl, Alt and Shift alone only work while Roguecord is in front.')
    else if (blocksTyping(binding)) notes.push('During a call, other programs do not get this key. Better take one with Ctrl or Alt, or a function key.')
    if (refusedGlobalKeys.value.includes(binding)) notes.push('The system refused this key, often because another program uses it. It only works while Roguecord is in front.')
  }
  return { ...entry, binding, notes, conflict: conflicts.map((id) => labels[id]).join(', ') }
}))
</script>

<template>
  <div class="max-w-2xl space-y-6">
    <ul class="divide-y divide-white/5 rounded-xl border border-white/5 bg-zinc-900 px-5">
      <li v-for="row in rows" :key="row.id" class="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <div class="min-w-0 flex-1 basis-48">
          <p class="text-sm font-medium text-zinc-200">{{ row.label }}<span v-if="row.hold" class="font-normal text-zinc-500"> (hold)</span></p>
          <p v-if="row.conflict" role="alert" class="mt-1 text-xs text-amber-300">Same key as: {{ row.conflict }}</p>
          <p v-for="note in row.notes" :key="note" class="mt-1 text-xs text-zinc-500">{{ note }}</p>
        </div>
        <KeybindInput :model-value="row.binding" :label="row.label" :hold="row.hold" @update:model-value="keybinds.setBinding(row.id, $event)" />
      </li>
    </ul>
    <SettingsSwitch
      v-if="isDesktop"
      v-model="globalKeybinds"
      label="Mute and push to talk also in the background"
      description="During a call, these keys work while another program is in front."
    />
    <p class="text-xs text-zinc-500">Keys without Ctrl or Alt do nothing while you type. Press Escape to keep the old key.</p>
    <button type="button" class="rounded-lg bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-700" @click="keybinds.resetBindings()">Reset all keys</button>
  </div>
</template>
