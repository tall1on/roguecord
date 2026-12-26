<script setup lang="ts">
import type { ForumTag } from '../../stores/chat'

defineProps<{ tag: ForumTag }>()
</script>

<template>
  <span class="inline-flex max-w-full items-center gap-1 rounded-full border border-white/10 bg-zinc-800/60 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
    <span v-if="tag.emoji" :key="tag.emoji" v-twemoji="tag.emoji" class="inline-flex shrink-0 items-center" aria-hidden="true"></span>
    <span class="truncate">{{ tag.name }}</span>
  </span>
</template>
