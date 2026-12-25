<script setup lang="ts">
import { computed, useId } from 'vue'
import { Plus, X } from 'lucide-vue-next'

export type ChipOption = {
  id: string
  label: string
  color?: string | null
  /** Why it cannot be chosen. */
  problem?: string | null
}

/** Several of a list, such as roles or channels. */
const props = withDefaults(defineProps<{
  label: string
  options: ChipOption[]
  /** The text of the field that adds one. */
  add: string
  empty?: string
  hint?: string
  max?: number
}>(), { empty: 'None', hint: '', max: 100 })
const chosen = defineModel<string[]>({ required: true })

const id = useId()
const chips = computed(() => chosen.value.map((entry) => props.options.find((option) => option.id === entry) ?? { id: entry, label: 'Unknown' }))
const remaining = computed(() => props.options.filter((option) => !chosen.value.includes(option.id)))

const pick = (event: Event) => {
  const select = event.target as HTMLSelectElement
  if (select.value) chosen.value = [...chosen.value, select.value]
  select.value = ''
}
</script>

<template>
  <div role="group" :aria-labelledby="id">
    <p :id="id" class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">{{ label }}</p>
    <div class="flex flex-wrap items-center gap-2">
      <span v-for="chip in chips" :key="chip.id" class="flex min-h-9 max-w-full items-center gap-1 rounded-lg bg-zinc-800 pl-3 text-sm font-medium text-zinc-200 touch:min-h-11">
        <span v-if="chip.color !== undefined" class="mr-1 h-2.5 w-2.5 shrink-0 rounded-full" :style="{ backgroundColor: chip.color || '#71717a' }"></span>
        <span class="truncate">{{ chip.label }}</span>
        <button type="button" class="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-zinc-400 hover:text-white touch:h-11 touch:w-11" :aria-label="`Remove ${chip.label}`" @click="chosen = chosen.filter((entry) => entry !== chip.id)"><X class="h-4 w-4" /></button>
      </span>
      <span v-if="!chips.length" class="text-sm text-zinc-500">{{ empty }}</span>
      <label v-if="remaining.length && chosen.length < max" class="relative flex min-h-9 items-center gap-1.5 rounded-lg border border-dashed border-white/15 px-3 text-sm font-medium text-zinc-300 focus-within:ring-1 focus-within:ring-indigo-500 hover:border-white/30 hover:text-white touch:min-h-11">
        <Plus class="h-4 w-4" />{{ add }}
        <select class="absolute inset-0 h-full w-full cursor-pointer bg-zinc-900 text-white opacity-0" :aria-label="`${label}: ${add}`" @change="pick">
          <option value="">{{ add }}</option>
          <option v-for="option in remaining" :key="option.id" :value="option.id" :disabled="!!option.problem">{{ option.label }}{{ option.problem ? ' (not possible)' : '' }}</option>
        </select>
      </label>
    </div>
    <p v-if="hint" class="mt-1.5 text-xs text-zinc-500">{{ hint }}</p>
  </div>
</template>
