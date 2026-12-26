<script setup lang="ts">
import { ref } from 'vue'
import { useChatStore, type Channel } from '../../stores/chat'
import { getChannelIcon, getChannelTypes } from '../../utils/channelTypes'
import DialogFrame from '../ui/DialogFrame.vue'

const props = withDefaults(defineProps<{ categoryId: string | null; type?: Channel['type'] }>(), { type: 'text' })
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const selectedType = ref(props.type)
const name = ref('')
const feedUrl = ref('')
const error = ref('')
const creating = ref(false)

const create = async () => {
  const channelName = name.value.trim()
  const url = feedUrl.value.trim()
  error.value = !channelName ? 'Channel name is required' : selectedType.value === 'rss' && !url ? 'RSS feed URL is required' : ''
  if (error.value || creating.value) return
  creating.value = true
  try {
    await chatStore.request('create_channel', {
      category_id: props.categoryId,
      name: channelName,
      type: selectedType.value,
      ...(selectedType.value === 'rss' ? { feed_url: url } : {})
    }, ({ type, payload }) => type === 'channel_created' && payload.channel?.name === channelName ? true : null)
    emit('close')
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Failed to create channel'
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <DialogFrame title="Create Channel" @close="emit('close')">
    <form id="create-channel" class="space-y-6" @submit.prevent="create">
      <fieldset class="space-y-2">
        <legend class="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-400">Channel Type</legend>
        <label
          v-for="entry in getChannelTypes()"
          :key="entry.type"
          class="flex cursor-pointer items-center gap-3 rounded-xl border border-white/5 p-3 transition-all hover:border-white/10 hover:bg-zinc-800/80"
          :class="selectedType === entry.type ? 'bg-zinc-800/50 ring-1 ring-indigo-500/50' : 'bg-zinc-900'"
        >
          <input v-model="selectedType" type="radio" name="channel-type" :value="entry.type" class="accent-indigo-500" />
          <component :is="entry.icon" class="h-5 w-5 shrink-0" :class="selectedType === entry.type ? 'text-indigo-400' : 'text-zinc-400'" />
          <span>
            <span class="block text-sm font-medium text-white">{{ entry.label }}</span>
            <span class="mt-0.5 block text-xs leading-relaxed text-zinc-500">{{ entry.description }}</span>
          </span>
        </label>
      </fieldset>

      <label class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Channel Name</span>
        <span class="flex items-center rounded-lg border border-white/5 bg-zinc-900 focus-within:ring-1 focus-within:ring-indigo-500">
          <component :is="getChannelIcon(selectedType)" class="ml-3 mr-2 h-4 w-4 shrink-0 text-zinc-400" />
          <input v-model="name" type="text" autofocus class="w-full bg-transparent py-2.5 pr-3 text-sm font-medium text-white placeholder:text-zinc-600 focus:outline-hidden" placeholder="new-channel" />
        </span>
      </label>

      <label v-if="selectedType === 'rss'" class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Feed URL</span>
        <input v-model="feedUrl" type="url" class="w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium text-white placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-indigo-500" placeholder="https://example.com/feed.xml" />
      </label>
      <p v-if="error" class="text-xs font-medium text-red-400" role="alert">{{ error }}</p>
    </form>
    <template #actions>
      <button type="button" class="px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Cancel</button>
      <button type="submit" form="create-channel" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:opacity-50" :disabled="creating">Create Channel</button>
    </template>
  </DialogFrame>
</template>
