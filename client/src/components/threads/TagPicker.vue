<script setup lang="ts">
import type { ForumTag } from '../../stores/chat'

const props = defineProps<{ tags: readonly ForumTag[]; label: string; max: number }>()
/** The ids of the chosen tags. */
const chosen = defineModel<string[]>({ required: true })

const isFull = () => chosen.value.length >= props.max
const toggle = (id: string) => {
  if (chosen.value.includes(id)) chosen.value = chosen.value.filter((entry) => entry !== id)
  else if (!isFull()) chosen.value = [...chosen.value, id]
}
</script>

<template>
  <div class="flex flex-wrap gap-1.5" role="group" :aria-label="label">
    <button
      v-for="tag in tags"
      :key="tag.id"
      type="button"
      class="inline-flex max-w-full items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40 touch:min-h-10"
      :class="chosen.includes(tag.id) ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-100' : 'border-white/10 bg-zinc-900 text-zinc-300 enabled:hover:text-white'"
      :aria-pressed="chosen.includes(tag.id)"
      :disabled="isFull() && !chosen.includes(tag.id)"
      @click="toggle(tag.id)"
    >
      <span v-if="tag.emoji" :key="tag.emoji" v-twemoji="tag.emoji" class="inline-flex shrink-0 items-center" aria-hidden="true"></span>
      <span class="truncate">{{ tag.name }}</span>
    </button>
  </div>
</template>
