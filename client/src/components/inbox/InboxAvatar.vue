<script setup lang="ts">
import { Users } from 'lucide-vue-next'

defineProps<{ name: string; group?: boolean; own?: boolean }>()
</script>

<template>
  <span class="inbox-avatar grid size-8 shrink-0 place-items-center rounded-full font-bold" :class="own ? 'bg-zinc-700 text-white' : 'text-indigo-300'" aria-hidden="true">
    <Users v-if="group" :size="17" /><template v-else>{{ name.charAt(0).toUpperCase() }}</template>
  </span>
</template>

<style scoped>
.inbox-avatar:not(.bg-zinc-700) {
  background: color-mix(in srgb, var(--color-indigo-500) 20%, transparent);
}
</style>
