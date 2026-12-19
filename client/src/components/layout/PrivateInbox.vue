<script setup lang="ts">
import { ArrowLeft, LockKeyhole, Send, SquarePen, X } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useChatStore } from '../../stores/chat'
import type { Letter } from '../../workers/inboxWorker'

const emit = defineEmits<{ close: [] }>()
const chat = useChatStore()
const inbox = chat.inbox
const me = computed(() => chat.identityInfo?.fingerprint || '')
const dialog = ref<HTMLDialogElement>()
const log = ref<HTMLElement>()
const selected = ref<string[]>([])
const picking = ref(false)
const query = ref('')
const draft = ref('')
const roster = computed(() => [...selected.value, me.value].sort())
const active = computed(() => selected.value.length > 0 && !picking.value)
const threads = computed(() => {
  const grouped = new Map<string, Letter[]>()
  for (const letter of inbox.letters.values()) {
    const key = letter.members.join(':')
    const thread = grouped.get(key) || []
    thread.push(letter)
    grouped.delete(key)
    grouped.set(key, thread)
  }
  return grouped
})
const messages = computed(() => threads.value.get(roster.value.join(':')) || [])
const people = computed(() => inbox.contacts.filter(peer => peer.name.toLowerCase().includes(query.value.toLowerCase()) || peer.id.startsWith(query.value)))
const name = (id: string, letter?: Letter) => id === me.value ? 'You' : inbox.contacts.find(c => c.id === id)?.name || letter?.names[id] || id.slice(0, 10)
const title = (members: string[], letter?: Letter) => members.filter(id => id !== me.value).map(id => name(id, letter)).join(', ')
const failed = (state: string) => !['Pending', 'Accepted', 'Delivered', 'Read'].includes(state)
const visible = new Set<Element>()
function markRead() {
  if (!document.hasFocus() || document.hidden || !dialog.value?.open) return
  for (const el of visible) {
    const key = el.getAttribute('data-letter')
    if (key && inbox.letters.get(key)?.read === false) inbox.submit({ type: 'read', key })
  }
}
const observer = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (e.isIntersecting) visible.add(e.target)
    else visible.delete(e.target)
  }
  markRead()
})
onMounted(() => {
  dialog.value?.showModal()
  window.addEventListener('focus', markRead)
  document.addEventListener('visibilitychange', markRead)
})
onBeforeUnmount(() => {
  observer.disconnect()
  window.removeEventListener('focus', markRead)
  document.removeEventListener('visibilitychange', markRead)
})
watch([active, () => messages.value.length], async () => {
  observer.disconnect()
  visible.clear()
  await nextTick()
  if (!log.value) return
  log.value.scrollTop = log.value.scrollHeight
  log.value.querySelectorAll('[data-letter]').forEach(el => observer.observe(el))
})
function back() {
  picking.value = false
  selected.value = []
  query.value = draft.value = ''
}
function submit() {
  if (!draft.value.trim()) return
  inbox.submit({ type: 'send', members: roster.value, text: draft.value.trim() })
  draft.value = ''
}
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" aria-label="Private messages" class="m-auto w-[min(42rem,96vw)] h-[min(44rem,92dvh)] rounded-2xl border border-white/10 bg-zinc-900 text-zinc-100 shadow-2xl backdrop:bg-black/70" @close="emit('close')">
      <section class="h-full flex flex-col text-sm">
        <header class="flex items-center gap-3 p-4 border-b border-white/10">
          <button v-if="active || picking" aria-label="Back" @click="back"><ArrowLeft :size="20" /></button>
          <div class="min-w-0 flex-1">
            <h2 class="font-semibold text-base truncate">{{ picking ? 'New conversation' : active ? title(selected, messages.at(-1)) : 'Private messages' }}</h2>
            <span class="flex gap-1 items-center text-xs text-indigo-300"><LockKeyhole :size="12" /> End-to-end encrypted</span>
          </div>
          <button v-if="!active && !picking" class="flex items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 hover:bg-indigo-500" @click="picking = true"><SquarePen :size="16" /> New</button>
          <button aria-label="Close" class="p-2 text-zinc-400 hover:text-white" @click="dialog?.close()"><X :size="20" /></button>
        </header>
        <p v-if="inbox.error" role="alert" class="p-3 text-red-300">{{ inbox.error }}</p>
        <template v-if="picking">
          <input v-model="query" class="m-4 p-3 bg-zinc-800 rounded-lg" placeholder="Search by name or fingerprint" aria-label="Find people" />
          <div class="flex-1 overflow-y-auto px-4">
            <p v-if="!people.length" class="text-zinc-400">{{ inbox.contacts.length ? 'No matching people.' : 'No routes available. Both people need to sign in to a shared server with private messaging enabled.' }}</p>
            <label v-for="peer in people" :key="peer.id" class="flex items-center gap-3 py-3 border-b border-white/5 cursor-pointer">
              <input v-model="selected" type="checkbox" :value="peer.id" :disabled="selected.length >= 9 && !selected.includes(peer.id)" class="accent-indigo-500" />
              <span class="min-w-0"><bdi>{{ peer.name }}</bdi><code class="block text-xs text-zinc-400 break-all">{{ peer.id }}</code></span>
            </label>
          </div>
          <button class="bg-indigo-600 disabled:opacity-50 p-3 m-4 rounded-lg" :disabled="!selected.length" @click="picking = false">{{ selected.length > 1 ? `Start group with ${selected.length} others` : 'Start conversation' }}</button>
        </template>
        <template v-else-if="active">
          <details class="px-4 py-2 text-xs text-zinc-400 border-b border-white/5 max-h-40 overflow-auto">
            <summary class="cursor-pointer">{{ roster.length }} participants · Verify fingerprints</summary>
            <p v-for="peer in roster" :key="peer" class="my-2">{{ name(peer, messages.at(-1)) }} <code class="block break-all">{{ peer }}</code></p>
          </details>
          <div ref="log" class="flex-1 overflow-y-auto p-4 space-y-4">
            <p v-if="!messages.length" class="text-zinc-400">Only these participants can decrypt messages. History stays on this device. Undelivered messages expire after 24 hours.</p>
            <article v-for="letter in messages" :key="letter.sender + letter.id" :data-letter="`${letter.sender}:${letter.id}`">
              <div class="flex items-baseline gap-2"><strong class="text-indigo-300 truncate">{{ name(letter.sender, letter) }}</strong><time class="text-zinc-500 text-xs">{{ new Date(letter.time).toLocaleString() }}</time></div>
              <p class="whitespace-pre-wrap break-words py-1">{{ letter.text }}</p>
              <div v-for="(delivery, peer) in letter.delivery" :key="peer" class="flex items-center gap-2 text-xs text-zinc-400">
                <span v-if="selected.length > 1">{{ name(peer, letter) }}:</span>
                <span :class="delivery.state === 'Read' ? 'text-indigo-300' : failed(delivery.state) ? 'text-red-300' : ''">{{ delivery.state === 'Accepted' ? 'Accepted by Roguecord' : delivery.state }}</span>
                <button v-if="failed(delivery.state)" class="underline" @click="inbox.submit({ type: 'retry', id: letter.id, peer })">Retry</button>
              </div>
            </article>
          </div>
          <form class="flex gap-2 p-4" @submit.prevent="submit">
            <textarea v-model="draft" aria-label="Private message" rows="2" maxlength="1500" placeholder="Write a private message" class="min-w-0 flex-1 resize-none bg-zinc-800 rounded-lg p-3" @keydown.enter.exact.prevent="submit" />
            <button type="submit" aria-label="Send" class="self-end p-3 rounded-lg bg-indigo-600 disabled:opacity-50" :disabled="!draft.trim()"><Send :size="18" /></button>
          </form>
        </template>
        <div v-else class="overflow-y-auto p-4">
          <p v-if="!threads.size" class="text-zinc-400">Choose New to message one person or start a group with people from your servers.</p>
          <button v-for="[key, items] in [...threads].reverse()" :key="key" class="flex items-center text-left gap-3 p-3 w-full rounded-lg hover:bg-zinc-800" @click="selected = key.split(':').filter(id => id !== me)">
            <span class="flex-1 min-w-0"><strong class="block truncate">{{ title(items[0]!.members, items.at(-1)) }}</strong><span class="block text-zinc-400 truncate">{{ items.at(-1)?.text }}</span></span>
            <span v-if="items.some(item => !item.read)" class="text-indigo-300 text-xs">Unread</span>
          </button>
        </div>
      </section>
    </dialog>
  </Teleport>
</template>
