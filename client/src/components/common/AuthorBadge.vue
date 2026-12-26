<script setup lang="ts">
import type { AuthorBadge } from '../../utils/messageOrigins'

/** Says next to a name that this is no person. */
defineProps<{ badge: AuthorBadge }>()
</script>

<template>
  <span
    class="author-badge inline-flex h-[15px] shrink-0 items-center self-center rounded bg-indigo-600 px-1 text-[9px] font-bold leading-none tracking-wide text-white"
    :title="badge === 'WEBHOOK' ? 'Sent by another program through a webhook' : 'A program, not a person'"
  >{{ badge }}</span>
</template>
