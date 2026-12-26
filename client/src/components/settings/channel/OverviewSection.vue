<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useChatStore, type Channel } from '../../../stores/chat'
import { hasMessages, hasThreads } from '../../../utils/channelRules'
import { formatSlowmode, slowmodeOptions } from '../../../utils/slowmode'
import type { ChannelSettingsTarget } from '../channelSections'
import SaveBar from '../SaveBar.vue'

const MAX_TOPIC_LENGTH = 1024

const props = defineProps<{ target: ChannelSettingsTarget }>()
const emit = defineEmits<{ dirty: [value: boolean] }>()

type Fields = Required<Pick<Channel, 'name' | 'category_id' | 'slowmode_seconds'>> & { topic: string; feed_url: string }

const chat = useChatStore()
const channel = computed(() => props.target.type === 'channel' ? chat.channels.find(({ id }) => id === props.target.id) : undefined)
const current = computed<Fields>(() => ({
  name: channel.value?.name ?? chat.categories.find(({ id }) => id === props.target.id)?.name ?? '',
  topic: channel.value?.topic ?? '',
  feed_url: channel.value?.feed_url ?? '',
  slowmode_seconds: channel.value?.slowmode_seconds ?? 0,
  category_id: channel.value?.category_id ?? null
}))

/** Only what was changed here, so that a change by somebody else in another field is not undone. */
const edits = reactive<Partial<Fields>>({})
const field = <K extends keyof Fields>(key: K) => computed<Fields[K]>({
  get: () => key in edits ? edits[key] as Fields[K] : current.value[key],
  set: (value) => {
    if (value === current.value[key]) delete edits[key]
    else (edits as Fields)[key] = value
  }
})
const name = field('name'), topic = field('topic'), feedUrl = field('feed_url'), slowmode = field('slowmode_seconds'), categoryId = field('category_id')

const isForum = computed(() => channel.value?.type === 'forum')
const hasSlowmode = computed(() => hasMessages(channel.value?.type) || hasThreads(channel.value?.type))
const hasTopic = computed(() => hasSlowmode.value || channel.value?.type === 'folder')
const categories = computed(() => [
  { id: null, name: 'No category' },
  ...chat.categories
].filter(({ id }) => id === current.value.category_id || chat.canInCategory(id, 'manage_channels')))

const saving = ref(false)
const saved = ref(false)
const error = ref('')
const isDirty = computed(() => Object.keys(edits).length > 0)
watch(isDirty, (value) => {
  if (value) saved.value = false
  emit('dirty', value)
})

const discard = () => {
  for (const key of Object.keys(edits) as (keyof Fields)[]) delete edits[key]
  error.value = ''
}

const save = async () => {
  if (saving.value || !isDirty.value) return
  error.value = name.value.trim() ? '' : 'A name is required'
  if (error.value) return
  saving.value = true
  const { type, id } = props.target
  const idKey = `${type}_id`
  try {
    // The list with the new values arrives before this answer.
    await chat.request(`update_${type}`, { ...edits, ...(type === 'channel' ? { channel_id: id } : { category_id: id }) },
      (message) => message.type === `${type}_updated` && message.payload[idKey] === id ? true : null)
    discard()
    saved.value = true
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Could not save'
  } finally {
    saving.value = false
  }
}

const labelClass = 'mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400'
const inputClass = 'w-full rounded-lg border border-white/10 bg-zinc-900 p-2.5 text-sm font-medium text-white placeholder:text-zinc-600 focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50'
</script>

<template>
  <form class="max-w-2xl space-y-6" @submit.prevent="save">
    <label class="block">
      <span :class="labelClass">Name</span>
      <input v-model="name" type="text" maxlength="100" required :class="inputClass" />
    </label>

    <label v-if="hasTopic" class="block">
      <span :class="labelClass">{{ isForum ? 'Guidelines' : 'Topic' }}</span>
      <textarea v-model="topic" rows="4" :maxlength="MAX_TOPIC_LENGTH" class="custom-scrollbar resize-y" :class="inputClass" :placeholder="isForum ? 'What are posts here about, and what should they contain?' : 'What is this channel about?'"></textarea>
      <span class="mt-1 flex justify-between gap-3 text-xs text-zinc-500"><span>Shown at the top of the channel.</span><span class="tabular-nums">{{ topic.length }} / {{ MAX_TOPIC_LENGTH }}</span></span>
    </label>

    <label v-if="channel?.type === 'rss'" class="block">
      <span :class="labelClass">Feed URL</span>
      <input v-model="feedUrl" type="url" required maxlength="2048" :class="inputClass" placeholder="https://example.com/feed.xml" />
    </label>

    <label v-if="hasSlowmode" class="block">
      <span :class="labelClass">Slowmode</span>
      <select v-model="slowmode" :class="inputClass">
        <option v-for="seconds in slowmodeOptions(current.slowmode_seconds)" :key="seconds" :value="seconds">{{ formatSlowmode(seconds) }}</option>
      </select>
      <span class="mt-1 block text-xs text-zinc-500">How long members wait between two {{ isForum ? 'posts, and between two messages in a post' : 'messages' }}. The right “Bypass slowmode” exempts them.</span>
    </label>

    <label v-if="channel" class="block">
      <span :class="labelClass">Category</span>
      <select v-model="categoryId" :class="inputClass">
        <option v-for="category in categories" :key="category.id ?? ''" :value="category.id">{{ category.name }}</option>
      </select>
      <span class="mt-1 block text-xs text-zinc-500">Another category can change who sees the channel and what they may do in it.</span>
    </label>
    <button type="submit" class="hidden" tabindex="-1">Save</button>
  </form>
  <SaveBar :dirty="isDirty" :saving="saving" :saved="saved" :error="error" @save="save" @discard="discard" />
</template>
