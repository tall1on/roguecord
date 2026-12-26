<script setup lang="ts">
import { AUTOMOD_LIMITS as LIMITS, type Rate, type SpamConfig } from '../../../../utils/automodRules'
import NumberField from './NumberField.vue'

const config = defineModel<SpamConfig>({ required: true })

type RateKey = 'flood' | 'repeats'
type LimitKey = 'mentions' | 'emoji' | 'lines' | 'capitals'
const RATES: { key: RateKey; label: string; text: string; start: Rate }[] = [
  { key: 'flood', label: 'Many messages in a short time', text: 'messages in', start: { count: 6, seconds: 5 } },
  { key: 'repeats', label: 'The same text again and again, also in several channels', text: 'times in', start: { count: 3, seconds: 60 } }
]
const LIMIT_ROWS: { key: LimitKey; label: string; before: string; after: string; min: number; max: number; start: number }[] = [
  { key: 'mentions', label: 'Too many mentions', before: 'At most', after: 'in a message', min: 0, max: LIMITS.perMessage, start: 8 },
  { key: 'emoji', label: 'Too many emoji', before: 'At most', after: 'in a message', min: 0, max: LIMITS.perMessage, start: 20 },
  { key: 'lines', label: 'Too many lines', before: 'At most', after: 'in a message', min: 1, max: LIMITS.perMessage, start: 30 },
  { key: 'capitals', label: 'Mostly capital letters', before: 'Less than', after: 'percent, in texts with 10 letters or more', min: 10, max: 100, start: 70 }
]

const set = (change: Partial<SpamConfig>) => { config.value = { ...config.value, ...change } }
const isOn = (event: Event) => (event.target as HTMLInputElement).checked
</script>

<template>
  <fieldset class="space-y-3">
    <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">What counts as spam</legend>
    <div v-for="{ key, label, text, start } in RATES" :key="key" class="rounded-lg border border-white/5 bg-zinc-950/50 p-3">
      <label class="flex cursor-pointer items-center gap-3 text-sm font-medium text-zinc-200">
        <input type="checkbox" class="size-4 shrink-0 accent-indigo-500" :checked="config[key] !== null" @change="set({ [key]: isOn($event) ? start : null })" />{{ label }}
      </label>
      <p v-if="config[key]" class="mt-2 flex flex-wrap items-center gap-2 pl-7 text-sm text-zinc-400">
        At most
        <NumberField :model-value="config[key]!.count" :label="`${label}: how many`" :min="1" :max="LIMITS.count" @update:model-value="set({ [key]: { ...config[key]!, count: $event } })" />
        {{ text }}
        <NumberField :model-value="config[key]!.seconds" :label="`${label}: seconds`" :min="1" :max="LIMITS.seconds" @update:model-value="set({ [key]: { ...config[key]!, seconds: $event } })" />
        seconds
      </p>
    </div>
    <div v-for="{ key, label, before, after, min, max, start } in LIMIT_ROWS" :key="key" class="rounded-lg border border-white/5 bg-zinc-950/50 p-3">
      <label class="flex cursor-pointer items-center gap-3 text-sm font-medium text-zinc-200">
        <input type="checkbox" class="size-4 shrink-0 accent-indigo-500" :checked="config[key] !== null" @change="set({ [key]: isOn($event) ? start : null })" />{{ label }}
      </label>
      <p v-if="config[key] !== null" class="mt-2 flex flex-wrap items-center gap-2 pl-7 text-sm text-zinc-400">
        {{ before }}
        <NumberField :model-value="config[key]!" :label="label" :min="min" :max="max" @update:model-value="set({ [key]: $event })" />
        {{ after }}
      </p>
    </div>
  </fieldset>
</template>
