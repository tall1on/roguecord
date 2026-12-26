<script setup lang="ts">
import { MessageSquare, Search, X } from 'lucide-vue-next'
import { computed, ref } from 'vue'
import { useInboxPeople } from '../../composables/useInboxPeople'
import InboxAvatar from './InboxAvatar.vue'

const emit = defineEmits<{ start: [thread: string] }>()
const { me, inbox, names, nameOf, cautionAbout } = useInboxPeople()
const picked = ref<string[]>([])
const query = ref('')
const people = computed(() => {
  const term = query.value.trim().toLowerCase()
  return inbox.contacts.filter((peer) => peer.name.toLowerCase().includes(term) || peer.id.startsWith(term))
})
const start = (ids: string[]) => {
  if (me.value && ids.length && ids.every((id) => names.value.has(id))) emit('start', [me.value, ...ids].sort().join(':'))
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col p-4 sm:p-6">
    <h3 class="text-lg font-bold">New conversation</h3>
    <p class="mb-4 mt-1 text-zinc-400">Message people from a shared server, even when they’re offline. Select up to nine people for a group.</p>
    <label class="flex items-center gap-2 rounded-lg bg-zinc-950 px-3 py-2.5 ring-indigo-400 focus-within:ring-1"><Search :size="16" class="text-zinc-500" /><input v-model="query" class="min-w-0 flex-1 outline-none" placeholder="Search names or fingerprints" aria-label="Find people" /></label>
    <div v-if="picked.length" class="mt-3 flex flex-wrap gap-2">
      <button v-for="id in picked" :key="id" type="button" class="flex max-w-full items-center gap-2 rounded-md bg-indigo-500/15 px-2 py-1 text-xs text-indigo-200" @click="picked = picked.filter((other) => other !== id)"><span class="truncate">{{ nameOf(id) }}</span><X :size="14" /></button>
    </div>
    <div class="mt-4 min-h-0 flex-1 overflow-y-auto">
      <p v-if="!people.length" class="text-zinc-400">{{ inbox.contacts.length ? 'No matching people.' : 'No contacts yet. Both people need to sign in to a shared server with private messaging enabled.' }}</p>
      <div v-for="peer in people" :key="peer.id" class="flex items-center gap-3 rounded-lg border-t border-white/5 px-2 py-3 hover:bg-zinc-800/60">
        <label class="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
          <input v-model="picked" type="checkbox" :value="peer.id" :disabled="picked.length >= 9 && !picked.includes(peer.id)" class="size-4 shrink-0 accent-indigo-500" />
          <InboxAvatar :name="peer.name" />
          <span class="min-w-0"><bdi class="block truncate font-semibold">{{ peer.name }}</bdi><code class="block truncate text-xs text-zinc-400" :title="peer.id">{{ peer.id.slice(0, 16) }}</code><span v-if="inbox.isBlocked(peer.id)" class="block text-xs text-red-300">Blocked</span><span v-if="cautionAbout(peer.id)" class="block text-xs text-amber-300">{{ cautionAbout(peer.id) }}</span></span>
        </label>
        <button v-if="!picked.length" type="button" class="rounded-full bg-zinc-950 p-2.5 text-zinc-300 hover:text-indigo-300" :aria-label="`Message ${peer.name}`" :title="`Message ${peer.name}`" @click="start([peer.id])"><MessageSquare :size="17" /></button>
      </div>
    </div>
    <button v-if="picked.length" type="button" class="mt-3 self-end rounded-lg bg-indigo-600 px-4 py-2.5 font-semibold hover:bg-indigo-500" @click="start(picked)">{{ picked.length > 1 ? `Start group with ${picked.length} others` : 'Start conversation' }}</button>
  </section>
</template>
