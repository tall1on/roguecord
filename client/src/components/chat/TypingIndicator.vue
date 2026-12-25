<script setup lang="ts">
import { computed } from 'vue'
import { useTypingStore } from '../../stores/typing'

const props = defineProps<{ channelId: string }>()

const typing = useTypingStore()
const text = computed(() => {
  const names = typing.typingNames(props.channelId)
  if (names.length > 3) return 'Several people are typing...'
  const last = names.pop()
  if (!last) return ''
  return names.length ? `${names.join(', ')} and ${last} are typing...` : `${last} is typing...`
})
</script>

<template>
  <!-- Lies in the free space at the end of the list, so that nothing moves when somebody starts. -->
  <div class="relative z-10 h-0 shrink-0">
    <p v-if="text" class="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1.5 truncate bg-zinc-950/90 px-4 text-xs leading-4 text-zinc-400">
      <span class="flex shrink-0 gap-0.5" aria-hidden="true">
        <span v-for="dot in 3" :key="dot" class="h-1 w-1 rounded-full bg-zinc-400 motion-safe:animate-pulse" :style="{ animationDelay: `${dot * 200}ms` }"></span>
      </span>
      <span class="truncate">{{ text }}</span>
    </p>
  </div>
</template>
