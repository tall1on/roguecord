<script setup lang="ts">
import { computed } from 'vue'
import { accentColor, compactMessages, reducedMotion, TEXT_SIZES, textSize, theme, type Theme } from '../../../utils/appearance'
import { hourFormat, type HourFormat } from '../../../utils/preferences'
import { formatClock } from '../../../utils/timeFormat'
import SettingsSwitch from './SettingsSwitch.vue'

const themes: [Theme, string][] = [['dark', 'Dark'], ['light', 'Light'], ['system', 'Like the system']]
const hours: [HourFormat, string][] = [['system', 'Like the system'], ['24', '24 hours'], ['12', '12 hours']]
const accents: [string, string][] = [
  ['', 'Indigo'], ['#2563eb', 'Blue'], ['#0891b2', 'Cyan'], ['#059669', 'Green'], ['#d97706', 'Amber'], ['#dc2626', 'Red'], ['#db2777', 'Pink'], ['#9333ea', 'Purple']
]
const isOwnAccent = computed(() => !accents.some(([color]) => color === accentColor.value))
const example = computed(() => formatClock(new Date(2026, 0, 1, 21, 30)))
</script>

<template>
  <div class="max-w-2xl space-y-6">
    <section class="space-y-5 rounded-xl border border-white/5 bg-zinc-900 p-5">
      <fieldset>
        <legend class="mb-2 text-sm font-medium text-zinc-200">Theme</legend>
        <div class="flex flex-wrap gap-2">
          <label v-for="[value, label] in themes" :key="value" class="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-200">
            <input v-model="theme" type="radio" name="theme" :value="value" class="size-4 accent-indigo-500" />{{ label }}
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend class="mb-2 text-sm font-medium text-zinc-200">Accent colour</legend>
        <div class="flex flex-wrap items-center gap-2">
          <button
            v-for="[color, label] in accents"
            :key="label"
            type="button"
            class="h-9 w-9 rounded-full border-2 border-transparent outline-offset-2 aria-pressed:outline-2 aria-pressed:outline-white"
            :style="{ backgroundColor: color || '#4f39f6' }"
            :aria-pressed="accentColor === color"
            :aria-label="label"
            :title="label"
            @click="accentColor = color"
          ></button>
          <label class="ml-2 flex cursor-pointer items-center gap-2 text-sm text-zinc-300">
            <input type="color" :value="accentColor || '#4f39f6'" class="h-9 w-9 cursor-pointer rounded bg-transparent" @change="accentColor = ($event.target as HTMLInputElement).value" />
            Own colour{{ isOwnAccent ? ' (used)' : '' }}
          </label>
        </div>
        <p class="mt-2 text-xs text-zinc-500">The app adjusts its brightness, so that text on it stays readable.</p>
      </fieldset>
    </section>

    <section class="space-y-5 rounded-xl border border-white/5 bg-zinc-900 p-5">
      <SettingsSwitch v-model="compactMessages" label="Compact messages" description="No profile pictures, and name and text in one line." />
      <label class="flex items-center justify-between gap-4 text-sm font-medium text-zinc-200">Text size
        <select v-model="textSize" class="rounded-lg border border-white/10 bg-zinc-950 p-2 text-sm text-white">
          <option v-for="size in TEXT_SIZES" :key="size" :value="size">{{ size }}%</option>
        </select>
      </label>
      <label class="flex items-center justify-between gap-4 text-sm font-medium text-zinc-200">
        <span>Time <span class="font-normal text-zinc-500">{{ example }}</span></span>
        <select v-model="hourFormat" class="rounded-lg border border-white/10 bg-zinc-950 p-2 text-sm text-white">
          <option v-for="[value, label] in hours" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <SettingsSwitch v-model="reducedMotion" label="Reduce motion" description="Fewer animations. Always on if your system asks for it." />
    </section>
    <p class="text-xs text-zinc-500">These settings are for this device.</p>
  </div>
</template>
