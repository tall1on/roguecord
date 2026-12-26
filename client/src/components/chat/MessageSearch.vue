<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Search, SlidersHorizontal } from 'lucide-vue-next'
import { useMessageEntries } from '../../composables/useMessageEntries'
import { useOpenFromPanel } from '../../composables/useOpenFromPanel'
import { useSearchHighlight } from '../../composables/useSearchHighlight'
import { useChatStore } from '../../stores/chat'
import { useMessageSearchStore } from '../../stores/messageSearch'
import type { MessageContentKind } from '../../utils/messageSearchCore'
import MemberPicker from '../common/MemberPicker.vue'
import MessagePreview from './MessagePreview.vue'

const TYPING_PAUSE_MS = 350
const kinds: { kind: MessageContentKind; label: string }[] = [{ kind: 'link', label: 'Link' }, { kind: 'file', label: 'File' }, { kind: 'image', label: 'Image' }]

const chatStore = useChatStore()
const search = useMessageSearchStore()
const open = useOpenFromPanel()
const input = ref<HTMLInputElement | null>(null)
const list = ref<HTMLElement | null>(null)

const channels = computed(() => chatStore.channels.filter((channel) =>
  (channel.type === 'text' || channel.type === 'rss' || channel.type === 'forum') && chatStore.canInChannel(channel.id, 'read_message_history')))
const channelNames = computed(() => new Map(chatStore.channels.map((channel) => [channel.id, `${channel.type === 'thread' ? '' : '#'}${channel.name}`])))
const filterCount = computed(() => {
  const { authorId, channelId, has, since, until } = search.filters
  return [authorId, channelId, since, until].filter(Boolean).length + has.length
})
const showFilters = ref(filterCount.value > 0)
const toggleKind = (kind: MessageContentKind) => {
  const { has } = search.filters
  search.filters.has = has.includes(kind) ? has.filter((entry) => entry !== kind) : [...has, kind]
}
const clearFilters = () => Object.assign(search.filters, { authorId: null, channelId: null, has: [], since: '', until: '' })

let timer: ReturnType<typeof setTimeout> | undefined
const run = () => {
  clearTimeout(timer)
  void search.run()
}
watch(() => search.filters.query, () => {
  clearTimeout(timer)
  timer = setTimeout(run, TYPING_PAUSE_MS)
})
watch(() => [search.filters.authorId, search.filters.channelId, search.filters.has, search.filters.since, search.filters.until], run)
onMounted(() => input.value?.focus())
onBeforeUnmount(() => clearTimeout(timer))

const entries = useMessageEntries(() => 'search', () => search.results.map((message) => ({ ...message, embeds: [] })))
const items = computed(() => {
  const messages = new Map(search.results.map((message) => [message.id, message]))
  return entries.value.flatMap((entry) => entry.type === 'message' && messages.has(entry.messageId) ? [{ entry, message: messages.get(entry.messageId)! }] : [])
})
useSearchHighlight(list, '.message-preview-text', () => search.filters.query, () => items.value)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <form class="shrink-0 space-y-3 border-b border-white/5 p-3" role="search" @submit.prevent="run">
      <div class="flex items-center gap-2">
        <div class="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-white/5 bg-zinc-900 px-2.5 focus-within:ring-1 focus-within:ring-indigo-500">
          <Search class="h-4 w-4 shrink-0 text-zinc-500" />
          <input
            ref="input"
            v-model="search.filters.query"
            type="search"
            maxlength="200"
            enterkeyhint="search"
            placeholder="Words or &quot;a phrase&quot;"
            aria-label="Search messages"
            class="min-w-0 flex-1 bg-transparent py-2 text-sm text-white outline-hidden placeholder:text-zinc-500"
          />
        </div>
        <button
          type="button"
          class="relative grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/5 transition-colors hover:text-white phone:h-11 phone:w-11"
          :class="showFilters ? 'bg-zinc-800 text-white' : 'bg-zinc-900 text-zinc-400'"
          aria-label="Filters"
          title="Filters"
          :aria-expanded="showFilters"
          @click="showFilters = !showFilters"
        >
          <SlidersHorizontal class="h-4 w-4" />
          <span v-if="filterCount" class="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-indigo-600 px-1 text-[10px] font-bold text-white">{{ filterCount }}</span>
        </button>
      </div>

      <div v-if="showFilters" class="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-2 gap-y-2 text-xs font-medium text-zinc-400">
        <span>From</span>
        <MemberPicker v-model="search.filters.authorId" label="From member" />
        <label for="message-search-channel">In</label>
        <select id="message-search-channel" v-model="search.filters.channelId" class="w-full rounded-lg border border-white/5 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-200 outline-hidden focus:ring-1 focus:ring-indigo-500 phone:py-2.5">
          <option :value="null">All channels</option>
          <option v-for="channel in channels" :key="channel.id" :value="channel.id">#{{ channel.name }}</option>
        </select>
        <span>Has</span>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="{ kind, label } in kinds"
            :key="kind"
            type="button"
            class="rounded-full border px-3 py-1 transition-colors phone:py-2.5"
            :class="search.filters.has.includes(kind) ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-100' : 'border-white/10 bg-zinc-900 text-zinc-300 hover:text-white'"
            :aria-pressed="search.filters.has.includes(kind)"
            @click="toggleKind(kind)"
          >{{ label }}</button>
        </div>
        <label for="message-search-since">Since</label>
        <input id="message-search-since" v-model="search.filters.since" type="date" :max="search.filters.until || undefined" class="w-full rounded-lg border border-white/5 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-200 outline-hidden scheme-dark focus:ring-1 focus:ring-indigo-500 phone:py-2.5" />
        <label for="message-search-until">Until</label>
        <input id="message-search-until" v-model="search.filters.until" type="date" :min="search.filters.since || undefined" class="w-full rounded-lg border border-white/5 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-200 outline-hidden scheme-dark focus:ring-1 focus:ring-indigo-500 phone:py-2.5" />
        <button v-if="filterCount" type="button" class="col-start-2 justify-self-start py-1 text-indigo-300 hover:text-white phone:py-2.5" @click="clearFilters">Clear filters</button>
      </div>
    </form>

    <div ref="list" class="custom-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto p-3" :aria-busy="search.loading">
      <p v-if="search.error" class="text-xs text-red-400" role="alert">{{ search.error }}</p>
      <MessagePreview
        v-for="item in items"
        :key="item.entry.key"
        :entry="item.entry"
        :message="item.message"
        :channel-name="channelNames.get(item.message.channel_id)"
        @open="open(item.message)"
      />
      <button
        v-if="search.next && items.length"
        type="button"
        class="w-full rounded-lg border border-white/5 bg-zinc-900 py-2 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-50 phone:py-3"
        :disabled="search.loading"
        @click="search.more()"
      >{{ search.loading ? 'Loading...' : 'Show more' }}</button>
      <p v-else-if="!items.length && !search.error" class="px-4 py-6 text-center text-sm text-zinc-500" role="status">
        {{ search.loading ? 'Searching...' : search.searched ? 'No messages found.' : 'Search all channels you can read. The beginning of a word is enough.' }}
      </p>
    </div>
  </div>
</template>

<style>
::highlight(message-search) {
  background-color: color-mix(in srgb, var(--color-indigo-500) 45%, transparent);
  color: white;
}
</style>
