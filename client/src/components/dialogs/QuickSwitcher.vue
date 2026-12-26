<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { AtSign, Server } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { useNotificationsStore } from '../../stores/notifications'
import { getMenuSections, openedMenu } from '../../ui/menus'
import { goToChannel, goToPrivateMessages, goToServer } from '../../ui/navigation'
import { getChannelIcon } from '../../utils/channelTypes'
import { searchSwitcher, type SwitcherEntry } from '../../utils/quickSwitcherCore'

const props = defineProps<{ onClosed: () => void }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const notifications = useNotificationsStore()
const dialog = ref<HTMLDialogElement | null>(null)
const list = ref<HTMLElement | null>(null)
const listId = useId()
const query = ref('')
const selected = ref(0)
const results = shallowRef<SwitcherEntry[]>([])

const MEMBER = 'member:'
const iconOf = (entry: SwitcherEntry) => entry.kind === 'server' ? Server : entry.kind === 'person' ? AtSign
  : getChannelIcon(chatStore.channels.find(({ id }) => id === entry.id)?.type ?? 'text')

const entries = computed<SwitcherEntry[]>(() => {
  const unread = new Set(notifications.unreadChannelIds)
  const active = chatStore.activeConnectionId
  const contacts = chatStore.inbox.contacts
  const reachable = new Set(contacts.map(({ name }) => name))
  return [
    ...chatStore.channels.map((channel) => ({
      kind: 'channel' as const,
      id: channel.id,
      name: channel.name,
      detail: (channel.parent_id ? chatStore.channels.find(({ id }) => id === channel.parent_id) : chatStore.categories.find(({ id }) => id === channel.category_id))?.name ?? '',
      unread: unread.has(channel.id)
    })),
    ...chatStore.savedConnections.filter(({ id }) => id !== active).map(({ address, name }) => ({ kind: 'server' as const, id: address, name, detail: new URL(address).host })),
    ...contacts.map((contact) => ({ kind: 'person' as const, id: contact.id, name: contact.name, detail: 'Private message' })),
    // Members whose app has no private messages.
    ...chatStore.users.filter(({ id, username }) => id !== chatStore.currentUser?.id && !reachable.has(username))
      .map(({ id, username }) => ({ kind: 'person' as const, id: MEMBER + id, name: username, detail: 'Member' }))
  ]
})

let worker: Worker | null = null
let request = 0
const show = (found: SwitcherEntry[]) => {
  results.value = found
  selected.value = 0
}
const searchHere = () => show(searchSwitcher(entries.value, query.value))
const ask = (withEntries: boolean) => {
  if (!worker) return searchHere()
  worker.postMessage({ id: ++request, query: query.value, ...(withEntries ? { entries: entries.value } : {}) })
}
try {
  worker = new Worker(new URL('../../workers/quickSwitcherWorker.ts', import.meta.url), { type: 'module', name: 'quick-switcher' })
  worker.onmessage = ({ data }) => { if (data.id === request) show(data.results) }
  worker.onerror = () => { worker = null; searchHere() }
} catch {
  worker = null
}
watch(entries, () => ask(true), { immediate: true })
watch(query, () => ask(false))
watch(selected, async () => {
  await nextTick()
  list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
})

const open = (entry: SwitcherEntry | undefined) => {
  if (!entry) return
  emit('close')
  if (entry.kind === 'channel') goToChannel(entry.id)
  else if (entry.kind === 'server') goToServer(entry.id)
  else if (entry.id.startsWith(MEMBER)) openMemberMenu(entry.id.slice(MEMBER.length))
  else goToPrivateMessages(entry.id)
}
const openMemberMenu = (userId: string) => {
  const user = chatStore.users.find(({ id }) => id === userId)
  if (user && getMenuSections('member', { user }).length) {
    openedMenu.value = { kind: 'member', target: { user }, x: window.innerWidth / 2 - 112, y: window.innerHeight * 0.15 }
  }
}
const move = (by: number) => {
  if (results.value.length) selected.value = (selected.value + by + results.value.length) % results.value.length
}

onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => {
  worker?.terminate()
  props.onClosed()
})
</script>

<template>
  <dialog
    ref="dialog"
    aria-label="Quick switcher"
    class="mx-auto mt-[12vh] mb-auto w-[34rem] max-w-[95vw] overflow-hidden rounded-xl border border-white/10 bg-zinc-950 p-0 text-zinc-300 shadow-2xl backdrop:bg-black/80 phone:mt-4"
    @cancel.prevent="emit('close')"
    @keydown.esc.stop
    @mousedown.self="emit('close')"
  >
    <input
      v-model="query"
      type="text"
      role="combobox"
      aria-label="Search for a channel, person or server"
      aria-expanded="true"
      :aria-controls="listId"
      :aria-activedescendant="results.length ? `${listId}-${selected}` : undefined"
      autofocus
      autocomplete="off"
      spellcheck="false"
      placeholder="Where do you want to go?"
      class="w-full border-b border-white/5 bg-transparent p-4 text-base text-white placeholder:text-zinc-500 focus:outline-hidden"
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
      @keydown.enter.prevent="!$event.isComposing && open(results[selected])"
    />
    <div :id="listId" ref="list" role="listbox" aria-label="Results" class="custom-scrollbar max-h-[50vh] overflow-y-auto p-2">
      <div
        v-for="(entry, index) in results"
        :id="`${listId}-${index}`"
        :key="`${entry.kind}:${entry.id}`"
        role="option"
        :aria-selected="index === selected"
        class="flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm phone:py-3"
        :class="index === selected ? 'bg-zinc-800 text-white' : 'text-zinc-300'"
        @mousemove="selected = index"
        @click="open(entry)"
      >
        <component :is="iconOf(entry)" class="h-4 w-4 shrink-0 text-zinc-400" />
        <span class="truncate font-medium">{{ entry.name }}</span>
        <span v-if="entry.unread" class="h-2 w-2 shrink-0 rounded-full bg-white" title="Unread"></span>
        <span class="ml-auto truncate pl-3 text-xs text-zinc-500">{{ entry.detail }}</span>
      </div>
      <p v-if="!results.length" class="p-4 text-center text-sm text-zinc-500">Nothing found.</p>
    </div>
    <p class="border-t border-white/5 px-4 py-2 text-xs text-zinc-500">Start with # for channels, @ for people, * for servers.</p>
  </dialog>
</template>
