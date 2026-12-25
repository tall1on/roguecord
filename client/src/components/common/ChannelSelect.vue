<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore, type Channel } from '../../stores/chat'

/** Picks one of the channels, listed by category. */
const props = defineProps<{ channels: Channel[]; label: string }>()
const channelId = defineModel<string>({ required: true })

const chat = useChatStore()
const groups = computed(() => [{ id: null, name: 'No category' }, ...chat.activeServerCategories]
  .map(({ id, name }) => ({ id, name, channels: props.channels.filter((channel) => (channel.category_id ?? null) === id) }))
  .filter((group) => group.channels.length > 0))
</script>

<template>
  <label class="block">
    <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">{{ label }}</span>
    <select v-model="channelId" class="min-h-10 w-full rounded-lg border border-white/10 bg-zinc-900 p-2 text-sm font-medium text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50 touch:min-h-11">
      <optgroup v-for="group in groups" :key="group.id ?? ''" :label="group.name">
        <option v-for="channel in group.channels" :key="channel.id" :value="channel.id">{{ channel.type === 'text' ? '#' : '' }}{{ channel.name }}</option>
      </optgroup>
    </select>
  </label>
</template>
