<script setup lang="ts">
import { computed } from 'vue'
import type { MessageReaction } from '../../stores/chat'
import { useExpressionsStore } from '../../stores/expressions'
import { readCustomEmoji } from '../../utils/expressions'

const props = defineProps<{
  reaction: MessageReaction
}>()

const emit = defineEmits<{
  toggle: [emoji: string]
}>()

const expressions = useExpressionsStore()
const custom = computed(() => readCustomEmoji(props.reaction.emoji))
const image = computed(() => custom.value && expressions.get('emoji', custom.value.id))
/** An emoji that is gone keeps the name it had. */
const label = computed(() => custom.value ? `:${image.value?.name ?? custom.value.name}:` : props.reaction.emoji)

const isActive = computed(() => props.reaction.reacted_by_current_user)

const reactionCountLabel = computed(() => {
  return props.reaction.count === 1
    ? '1 reaction'
    : `${props.reaction.count} reactions`
})

const reactionTitle = computed(() => {
  return isActive.value
    ? `You reacted with ${label.value} • ${reactionCountLabel.value}`
    : `${reactionCountLabel.value} with ${label.value}`
})

const reactionAriaLabel = computed(() => {
  const ownership = isActive.value ? 'You reacted' : 'Other users reacted'
  const action = isActive.value ? 'remove your reaction' : 'add your reaction'

  return `${ownership} with ${label.value}; ${reactionCountLabel.value}. Click to ${action}.`
})

const toggleReaction = () => {
  emit('toggle', props.reaction.emoji)
}
</script>

<template>
  <button
    type="button"
    class="relative inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-xs transition-all duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[#313338]"
    :class="isActive
      ? 'border-indigo-400/45 bg-indigo-500/10 text-indigo-100 shadow-none ring-1 ring-inset ring-indigo-400/20 hover:border-indigo-300/60 hover:bg-indigo-500/15 hover:text-white focus-visible:ring-indigo-400/70'
      : 'border-white/10 bg-zinc-900/70 text-zinc-300 hover:border-white/20 hover:bg-zinc-800/90 hover:text-white focus-visible:ring-zinc-500'"
    :aria-pressed="isActive"
    :aria-label="reactionAriaLabel"
    :title="reactionTitle"
    @click="toggleReaction"
  >
    <img v-if="image" :src="image.url" alt="" class="h-4 w-auto max-w-10 object-contain" />
    <span v-else-if="custom" class="max-w-32 truncate font-medium" aria-hidden="true">{{ label }}</span>
    <span v-else v-twemoji="reaction.emoji" class="inline-flex items-center" aria-hidden="true"></span>
    <span class="tabular-nums">{{ reaction.count }}</span>
  </button>
</template>
