<script setup lang="ts">
defineProps<{ count: number }>()
</script>

<template>
  <span v-if="count > 0" class="shrink-0 rounded-full bg-red-500 px-1.5 text-center text-[11px] font-bold leading-[18px] text-white" role="img" :aria-label="`${count} unread ${count === 1 ? 'mention' : 'mentions'}`">{{ count > 99 ? '99+' : count }}</span>
</template>
