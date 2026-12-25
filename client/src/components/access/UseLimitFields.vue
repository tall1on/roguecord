<script setup lang="ts">
/** How long and how often an invite or key works. Null is without a limit. */
const expiresIn = defineModel<number | null>('expiresIn', { required: true })
const maxUses = defineModel<number | null>('maxUses', { required: true })

const HOUR = 60 * 60
const lifetimes: [string, number | null][] = [
  ['30 minutes', HOUR / 2], ['1 hour', HOUR], ['6 hours', 6 * HOUR], ['12 hours', 12 * HOUR], ['1 day', 24 * HOUR],
  ['7 days', 7 * 24 * HOUR], ['30 days', 30 * 24 * HOUR], ['Never', null]
]
const uses = [1, 5, 10, 25, 50, 100]
</script>

<template>
  <div class="grid grid-cols-2 gap-3">
    <label class="block text-xs font-bold uppercase tracking-wider text-zinc-400">Expires after
      <select v-model="expiresIn" class="mt-2 w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium normal-case tracking-normal text-white outline-hidden focus:ring-1 focus:ring-indigo-500">
        <option v-for="[name, seconds] in lifetimes" :key="name" :value="seconds" class="bg-zinc-900">{{ name }}</option>
      </select>
    </label>
    <label class="block text-xs font-bold uppercase tracking-wider text-zinc-400">Number of uses
      <select v-model="maxUses" class="mt-2 w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium normal-case tracking-normal text-white outline-hidden focus:ring-1 focus:ring-indigo-500">
        <option :value="null" class="bg-zinc-900">No limit</option>
        <option v-for="count in uses" :key="count" :value="count" class="bg-zinc-900">{{ count }}</option>
      </select>
    </label>
  </div>
</template>
