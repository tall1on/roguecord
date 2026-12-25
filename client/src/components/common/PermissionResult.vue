<script setup lang="ts">
import { Check, X } from 'lucide-vue-next'

/** One permission, whether it is granted, and optionally why. */
defineProps<{ label: string; granted: boolean; reason?: string }>()
</script>

<template>
  <li class="flex items-start gap-3 border-b border-white/5 py-2 last:border-0">
    <component :is="granted ? Check : X" class="mt-0.5 h-4 w-4 shrink-0" :class="granted ? 'text-emerald-400' : 'text-rose-400'" :aria-label="granted ? 'Granted:' : 'Denied:'" role="img" />
    <div class="min-w-0">
      <p class="text-sm font-medium" :class="granted ? 'text-zinc-100' : 'text-zinc-400'">{{ label }}</p>
      <p v-if="reason" class="break-words text-xs leading-5 text-zinc-500">{{ reason }}</p>
    </div>
  </li>
</template>
