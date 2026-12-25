<script setup lang="ts">
import type { usePagedList } from '../../../composables/usePagedList'

/** What is around the entries of a `usePagedList`: loading, nothing there, errors and more. */
defineProps<{ list: ReturnType<typeof usePagedList<any>>; empty: string }>()
</script>

<template>
  <p v-if="list.error.value" class="mb-3 text-sm text-rose-300" role="alert">
    {{ list.error.value }} <button type="button" class="ml-1 font-medium underline" @click="list.load()">Try again</button>
  </p>
  <ul v-if="list.entries.value.length" class="space-y-2" :aria-busy="list.loading.value"><slot /></ul>
  <p v-else-if="list.loaded.value" class="py-10 text-center text-sm text-zinc-500">{{ empty }}</p>
  <p v-else-if="list.loading.value" class="py-10 text-center text-sm text-zinc-500" role="status">Loading…</p>
  <button
    v-if="list.hasMore()"
    type="button"
    class="mx-auto mt-4 block rounded-lg bg-zinc-800 px-4 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-zinc-700 disabled:opacity-50"
    :disabled="list.loading.value"
    @click="list.load(true)"
  >Load more</button>
</template>
