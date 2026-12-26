<script setup lang="ts">
import { Plus, Search, Users } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useInboxPeople } from '../../composables/useInboxPeople'
import { summarizeLetter } from '../../utils/inboxRelays'
import { letterKey } from '../../utils/inboxTypes'
import InboxAvatar from './InboxAvatar.vue'

defineProps<{ showError: boolean }>()
const emit = defineEmits<{ select: [thread: string] }>()
const { me, inbox, titleOf } = useInboxPeople()
const search = ref('')

const all = computed(() => [...inbox.threads].map(([key, { items, unread }]) => {
  const last = items.at(-1)!
  return { key, last, label: titleOf(last.members, last), unread }
}).reverse())
watch(() => all.value.slice(0, 100).map(({ last }) => last), (letters) => inbox.prepareTexts(letters), { immediate: true })
const rows = computed(() => {
  const term = search.value.trim().toLowerCase()
  return all.value.filter(({ label }) => label.toLowerCase().includes(term)).map((row) => ({
    ...row, preview: inbox.drafts.get(row.key) || summarizeLetter(row.last, row.last.sender === me.value, inbox.texts.get(letterKey(row.last))?.plain)
  }))
})
</script>

<template>
  <header class="flex h-14 shrink-0 items-center border-b border-white/5 px-3">
    <label class="flex w-full items-center gap-2 rounded-lg bg-zinc-900 px-2.5 py-2 text-zinc-400 ring-indigo-400 focus-within:ring-1">
      <Search :size="15" /><input v-model="search" type="search" placeholder="Find a conversation" aria-label="Find a conversation" class="min-w-0 flex-1 bg-transparent text-xs text-white outline-none" />
    </label>
  </header>
  <div class="min-h-0 flex-1 overflow-y-auto p-2">
    <button type="button" class="flex w-full items-center gap-3 rounded-lg p-3 font-semibold hover:bg-zinc-800" :class="!inbox.activeThread ? 'bg-indigo-500/15 text-indigo-300' : 'text-zinc-400'" @click="emit('select', '')">
      <Users :size="18" /> People
    </button>
    <div class="mb-1 mt-4 flex items-center justify-between pl-2 text-zinc-400">
      <h1 class="text-[11px] font-bold uppercase tracking-wider">Private messages</h1>
      <button type="button" title="New conversation" aria-label="New conversation" class="p-2 hover:text-white" @click="emit('select', '')"><Plus :size="16" /></button>
    </div>
    <button v-for="row in rows" :key="row.key" type="button" class="mb-0.5 flex w-full items-center gap-2.5 rounded-lg p-2 text-left hover:bg-zinc-800" :class="inbox.activeThread === row.key ? 'bg-zinc-800 text-white' : 'text-zinc-300'" :aria-current="inbox.activeThread === row.key ? 'true' : undefined" @click="emit('select', row.key)">
      <InboxAvatar :name="row.label" :group="row.last.members.length > 2" />
      <span class="min-w-0 flex-1">
        <strong class="block truncate" :class="row.unread ? 'text-white' : 'font-medium'">{{ row.label }}</strong>
        <span class="block truncate text-xs text-zinc-400"><span v-if="inbox.drafts.has(row.key)" class="text-indigo-300">Draft: </span>{{ row.preview }}</span>
      </span>
      <span v-if="row.unread" class="rounded-full bg-indigo-600 px-1.5 text-xs font-semibold text-white">{{ row.unread }}</span>
    </button>
    <p v-if="!rows.length" class="px-2 text-xs text-zinc-500">{{ search ? 'No matching conversations.' : 'Start a conversation from People.' }}</p>
    <p v-if="showError && inbox.error" role="alert" class="p-2 text-red-300">{{ inbox.error }}</p>
  </div>
</template>
