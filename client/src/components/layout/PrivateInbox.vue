<script setup lang="ts">
import { AtSign, Check, CheckCheck, Clock3, ImagePlus, LockKeyhole, MessageSquare, Plus, Search, Send, Smile, Trash2, Users, X } from 'lucide-vue-next'
import EmojiPickerPanel from '../common/EmojiPickerPanel.vue'
import { prepareInboxImage } from '../../utils/imageWorkerClient'
import { getHour12 } from '../../utils/timeFormat'
import { MAX_CAPTION, MAX_TEXT, validContent } from '../../utils/inboxContent'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useChatStore } from '../../stores/chat'
import type { Letter } from '../../workers/inboxWorker'
import ChannelListSidebar from './ChannelListSidebar.vue'
import PhoneBackButton from './PhoneBackButton.vue'
import { usePhonePane } from '../../composables/usePhonePane'

defineEmits<{ 'open-settings': [] }>()
const chat = useChatStore()
const inbox = chat.inbox
const me = computed(() => chat.identityInfo?.fingerprint || '')
const picked = ref<string[]>([])
const query = ref('')
const search = ref('')
const { isPhone: narrow, contentOpen, openContent, closeContent } = usePhonePane()
const showList = computed(() => !contentOpen.value)
const showMembers = ref(false)
const log = ref<HTMLElement>()
const composer = ref<HTMLTextAreaElement>()
const pickerOpen = ref(false)
const fileInput = ref<HTMLInputElement>()
const image = ref<string>()
const imageError = ref('')
const preparing = ref(false)
let request = 0
const roster = computed(() => inbox.activeThread ? inbox.activeThread.split(':') : [])
const group = computed(() => roster.value.length > 2)
const messages = computed(() => inbox.threads.get(inbox.activeThread)?.items ?? [])
const latest = computed(() => messages.value.at(-1))
const draft = computed({
  get: () => inbox.drafts.get(inbox.activeThread) ?? '',
  set: value => {
    if (value) inbox.drafts.set(inbox.activeThread, value)
    else inbox.drafts.delete(inbox.activeThread)
  }
})
const names = computed(() => new Map(inbox.contacts.map(c => [c.id, c.name])))
const name = (id: string, letter?: Letter) => id === me.value ? 'You' : names.value.get(id) || letter?.names[id] || id.slice(0, 10)
// Names come from servers, so they can be wrong or taken by somebody else.
const caution = (id: string) => {
  const contact = inbox.contacts.find(c => c.id === id)
  if (!contact) return ''
  return [
    ...contact.others.map(other => `Called “${other.name}” on ${other.server}.`),
    ...(inbox.contacts.some(c => c.id !== id && c.name === contact.name) ? ['Somebody else has the same name. Compare the fingerprint.'] : [])
  ].join(' ')
}
const title = (members: string[], letter?: Letter) => members.filter(id => id !== me.value).map(id => name(id, letter)).join(', ')
const heading = computed(() => title(roster.value, latest.value))
const people = computed(() => {
  const term = query.value.trim().toLowerCase()
  return inbox.contacts.filter(peer => peer.name.toLowerCase().includes(term) || peer.id.startsWith(term))
})
const conversations = computed(() => {
  const term = search.value.trim().toLowerCase()
  const rows = []
  for (const [key, thread] of inbox.threads) {
    const last = thread.items.at(-1)!
    const label = title(last.members, last)
    if (label.toLowerCase().includes(term)) rows.push({ key, last, label, unread: thread.unread })
  }
  return rows.reverse()
})
const time = computed(() => new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: getHour12() }))
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const waiting = (state: string) => state === 'Pending' || state === 'Waiting for a secure device'
const failed = (state: string) => !waiting(state) && !['Accepted', 'Delivered', 'Read'].includes(state)

function showThread(key: string) {
  inbox.activeThread = key
  picked.value = []
  query.value = ''
  showMembers.value = key.split(':').length > 2 && window.innerWidth >= 1100
}
function selectThread(key: string) {
  showThread(key)
  openContent()
  if (key && !narrow.value) void nextTick(() => composer.value?.focus())
}
function start(ids: string[]) {
  if (!me.value || !ids.length || ids.some(id => !names.value.has(id))) return
  selectThread([me.value, ...ids].sort().join(':'))
}
function deleteThread() {
  const key = inbox.activeThread
  if (!window.confirm(`Delete the conversation with ${heading.value} from this device? This clears local messages, unsent messages and drafts. Other devices are not affected.`)) return
  inbox.submit({ type: 'deleteThread', key })
}
function clearImage() {
  request++
  image.value = undefined
  imageError.value = ''
  preparing.value = false
}
watch(() => inbox.activeThread, () => {
  clearImage()
  pickerOpen.value = false
}, { flush: 'sync' })
async function attach(file?: File) {
  if (!file) return
  clearImage()
  const token = request
  preparing.value = true
  try {
    const url = await prepareInboxImage(file)
    if (token === request) image.value = url
  } catch (error) {
    if (token === request) imageError.value = error instanceof Error ? error.message : 'Could not attach image.'
  } finally {
    if (token === request) preparing.value = false
  }
}
function paste(event: ClipboardEvent) {
  const file = event.clipboardData?.files[0]
  if (!file?.type.startsWith('image/')) return
  event.preventDefault()
  void attach(file)
}
function insertEmoji({ i }: { i: string }) {
  const field = composer.value
  if (!field || field.value.length - (field.selectionEnd - field.selectionStart) + i.length > field.maxLength) return
  field.setRangeText(i, field.selectionStart, field.selectionEnd, 'end')
  draft.value = field.value
  pickerOpen.value = false
  field.focus()
}
const canSend = computed(() => !preparing.value && validContent(draft.value.trim(), image.value))
function submit() {
  if (!canSend.value) return
  inbox.submit({ type: 'send', members: [...roster.value], text: draft.value.trim(), image: image.value })
  clearImage()
  pickerOpen.value = false
  draft.value = ''
  composer.value?.focus()
}
watch(narrow, phone => {
  if (!phone) return
  showMembers.value = false
  if (inbox.activeThread) openContent({ replace: true })
})
watch(me, () => { showThread(''); closeContent() })

const visible = new Set<Element>()
function markRead() {
  if (!document.hasFocus() || document.hidden || !log.value?.clientHeight) return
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
  window.addEventListener('focus', markRead)
  document.addEventListener('visibilitychange', markRead)
})
onBeforeUnmount(() => {
  observer.disconnect()
  window.removeEventListener('focus', markRead)
  document.removeEventListener('visibilitychange', markRead)
})
watch([() => inbox.activeThread, () => messages.value.length, showList], async ([key], previous) => {
  const current = log.value
  const follow = key !== previous?.[0] || !current || latest.value?.sender === me.value ||
    current.scrollHeight - current.scrollTop - current.clientHeight < 80
  observer.disconnect()
  visible.clear()
  await nextTick()
  if (!log.value) return
  if (follow) log.value.scrollTop = log.value.scrollHeight
  log.value.querySelectorAll('[data-letter]').forEach(el => observer.observe(el))
}, { immediate: true })
</script>

<template>
  <div class="flex flex-1 min-w-0 min-h-0 text-sm text-zinc-100">
    <ChannelListSidebar v-if="!narrow || showList" :phone-layout="narrow" :can-open-server-settings="false" :can-manage-channels="false" @open-admin="$emit('open-settings')">
      <header class="flex items-center px-3 h-14 shrink-0 border-b border-white/5">
        <label class="flex items-center gap-2 rounded-lg bg-zinc-900 text-zinc-400 px-2.5 py-2 w-full focus-within:ring-1 ring-indigo-400">
          <Search :size="15" /><input v-model="search" type="search" placeholder="Find a conversation" aria-label="Find a conversation" class="min-w-0 flex-1 bg-transparent outline-none text-xs text-white" />
        </label>
      </header>
      <div class="flex-1 min-h-0 overflow-y-auto p-2">
        <button class="flex items-center gap-3 p-3 w-full rounded-lg font-semibold hover:bg-zinc-800" :class="!inbox.activeThread ? 'bg-indigo-500/15 text-indigo-300' : 'text-zinc-400'" @click="selectThread('')">
          <Users :size="18" /> People
        </button>
        <div class="flex items-center justify-between pl-2 mt-4 mb-1 text-zinc-400">
          <h1 class="uppercase text-[11px] font-bold tracking-wider">Private messages</h1>
          <button title="New conversation" aria-label="New conversation" class="hover:text-white p-2" @click="selectThread('')"><Plus :size="16" /></button>
        </div>
        <button v-for="row in conversations" :key="row.key" class="flex items-center text-left gap-2.5 w-full p-2 rounded-lg hover:bg-zinc-800 mb-0.5" :class="inbox.activeThread === row.key ? 'bg-zinc-800 text-white' : 'text-zinc-300'" :aria-current="inbox.activeThread === row.key ? 'true' : undefined" @click="selectThread(row.key)">
          <span class="avatar"><Users v-if="row.last.members.length > 2" :size="17" /><template v-else>{{ row.label.charAt(0).toUpperCase() }}</template></span>
          <span class="flex-1 min-w-0">
            <strong class="block truncate" :class="row.unread ? 'text-white' : 'font-medium'">{{ row.label }}</strong>
            <span class="block truncate text-xs text-zinc-400"><span v-if="inbox.drafts.has(row.key)" class="text-indigo-300">Draft: </span>{{ inbox.drafts.get(row.key) || row.last.text || 'Image' }}</span>
          </span>
          <span v-if="row.unread" class="bg-indigo-600 text-white text-xs font-semibold rounded-full px-1.5">{{ row.unread }}</span>
        </button>
        <p v-if="!conversations.length" class="px-2 text-xs text-zinc-500">{{ search ? 'No matching conversations.' : 'Start a conversation from People.' }}</p>
        <p v-if="narrow && inbox.error" role="alert" class="p-2 text-red-300">{{ inbox.error }}</p>
      </div>
    </ChannelListSidebar>

    <main v-if="!showList" class="flex flex-1 min-w-0 flex-col bg-zinc-900 border-l border-white/5 phone:border-l-0 phone:pb-[env(safe-area-inset-bottom,0px)]">
      <header class="flex items-center gap-2.5 px-3 sm:px-5 h-14 shrink-0 border-b border-white/5 shadow-xs">
        <PhoneBackButton label="Back to messages" />
        <component :is="group || !inbox.activeThread ? Users : AtSign" class="text-zinc-400 shrink-0" :size="19" />
        <h2 class="font-bold truncate text-base">{{ heading || 'People' }}</h2>
        <div class="flex-1" />
        <span class="hidden sm:flex items-center gap-1.5 text-xs text-zinc-400"><LockKeyhole :size="13" class="text-indigo-300" /> End-to-end encrypted</span>
        <button v-if="inbox.activeThread" class="p-2 phone:p-3 rounded-lg hover:bg-white/5" :class="showMembers ? 'text-indigo-300' : 'text-zinc-400'" title="Participants and fingerprints" aria-label="Participants and fingerprints" :aria-expanded="showMembers" @click="showMembers = !showMembers"><Users :size="19" /></button>
        <button v-if="messages.length" class="p-2 phone:p-3 rounded-lg text-zinc-400 hover:bg-red-500/10 hover:text-red-400" title="Delete conversation on this device" aria-label="Delete conversation on this device" @click="deleteThread"><Trash2 :size="19" /></button>
      </header>
      <p v-if="inbox.error" role="alert" class="px-4 py-2 text-red-300 bg-red-500/10">{{ inbox.error }}</p>

      <template v-if="!inbox.activeThread">
        <section class="flex flex-col min-h-0 flex-1 p-4 sm:p-6">
          <h3 class="font-bold text-lg">New conversation</h3>
          <p class="text-zinc-400 mt-1 mb-4">Message people from a shared server, even when they’re offline. Select up to nine people for a group.</p>
          <label class="flex gap-2 items-center bg-zinc-950 rounded-lg px-3 py-2.5 focus-within:ring-1 ring-indigo-400"><Search :size="16" class="text-zinc-500" /><input v-model="query" class="min-w-0 flex-1 outline-none" placeholder="Search names or fingerprints" aria-label="Find people" /></label>
          <div v-if="picked.length" class="flex gap-2 flex-wrap mt-3">
            <button v-for="id in picked" :key="id" class="flex items-center gap-2 rounded-md bg-indigo-500/15 text-indigo-200 text-xs px-2 py-1 max-w-full" @click="picked = picked.filter(p => p !== id)"><span class="truncate">{{ name(id) }}</span><X :size="14" /></button>
          </div>
          <div class="flex-1 min-h-0 overflow-y-auto mt-4">
            <p v-if="!people.length" class="text-zinc-400">{{ inbox.contacts.length ? 'No matching people.' : 'No contacts yet. Both people need to sign in to a shared server with private messaging enabled.' }}</p>
            <div v-for="peer in people" :key="peer.id" class="flex items-center gap-3 px-2 py-3 border-t border-white/5 hover:bg-zinc-800/60 rounded-lg">
              <label class="flex flex-1 min-w-0 gap-3 items-center cursor-pointer">
                <input v-model="picked" type="checkbox" :value="peer.id" :disabled="picked.length >= 9 && !picked.includes(peer.id)" class="accent-indigo-500 size-4 shrink-0" />
                <span class="avatar">{{ peer.name.charAt(0).toUpperCase() }}</span>
                <span class="min-w-0"><bdi class="block font-semibold truncate">{{ peer.name }}</bdi><code class="block text-xs text-zinc-400 truncate" :title="peer.id">{{ peer.id.slice(0, 16) }}</code><span v-if="caution(peer.id)" class="block text-xs text-amber-300">{{ caution(peer.id) }}</span></span>
              </label>
              <button v-if="!picked.length" class="p-2.5 bg-zinc-950 rounded-full text-zinc-300 hover:text-indigo-300" :aria-label="`Message ${peer.name}`" :title="`Message ${peer.name}`" @click="start([peer.id])"><MessageSquare :size="17" /></button>
            </div>
          </div>
          <button v-if="picked.length" class="mt-3 self-end rounded-lg px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 font-semibold" @click="start(picked)">{{ picked.length > 1 ? `Start group with ${picked.length} others` : 'Start conversation' }}</button>
        </section>
      </template>

      <div v-else class="flex flex-1 min-h-0">
        <section v-show="!narrow || !showMembers" class="flex flex-col min-w-0 flex-1">
          <div ref="log" class="flex-1 overflow-y-auto min-h-0" role="log" aria-label="Private messages">
            <div class="min-h-full flex flex-col justify-end py-4">
              <div class="mx-4 sm:mx-6 py-5 mb-2 border-b border-white/5">
                <div class="grid place-items-center size-14 rounded-full bg-indigo-500/15 text-indigo-300 mb-3"><component :is="group ? Users : AtSign" :size="28" /></div>
                <h3 class="text-2xl font-bold break-words">{{ heading }}</h3>
                <p class="text-zinc-400 mt-1 text-xs leading-5">End-to-end encrypted. Each registered device gets its own copy. The server keeps encrypted copies until delivery or removal from the server.</p>
              </div>
              <article v-for="letter in messages" :key="letter.sender + letter.id" :data-letter="`${letter.sender}:${letter.id}`" class="flex gap-3 px-4 sm:px-6 py-2 hover:bg-white/[0.025]">
                <span class="avatar" :class="{ 'bg-zinc-700 text-white': letter.sender === me }">{{ name(letter.sender, letter).charAt(0).toUpperCase() }}</span>
                <div class="flex-1 min-w-0">
                  <div class="flex flex-wrap gap-x-2 items-baseline"><strong class="truncate" :class="{ 'text-indigo-300': letter.sender !== me }">{{ name(letter.sender, letter) }}</strong><time class="text-zinc-500 text-[11px]">{{ date.format(letter.time) }} {{ time.format(letter.time) }}</time></div>
                  <p v-if="letter.text" class="whitespace-pre-wrap break-words text-[15px] leading-6 text-zinc-200">{{ letter.text }}</p>
                  <img v-if="letter.image" :src="letter.image" alt="Attached image" class="my-1 max-w-full max-h-80 rounded-lg" />
                  <div class="flex flex-wrap gap-x-3 gap-y-1">
                    <span v-for="(delivery, peer) in letter.delivery" :key="peer" class="flex items-center gap-1 text-[11px] break-all" :class="delivery.state === 'Read' ? 'text-indigo-300' : failed(delivery.state) ? 'text-red-300' : 'text-zinc-400'">
                      <component v-if="!failed(delivery.state)" :is="waiting(delivery.state) ? Clock3 : delivery.state === 'Accepted' ? Check : CheckCheck" :size="13" />
                      <span v-if="group">{{ name(peer, letter) }}:</span>{{ delivery.state === 'Accepted' ? 'Accepted by Roguecord' : delivery.state }}
                      <button v-if="failed(delivery.state)" class="underline" @click="inbox.submit({ type: 'retry', id: letter.id, peer })">Retry</button>
                    </span>
                  </div>
                </div>
              </article>
            </div>
          </div>
          <div v-if="image || preparing || imageError" class="mx-3 sm:mx-5 mb-2 flex items-center gap-3 text-xs text-zinc-400">
            <img v-if="image" :src="image" alt="Attachment preview" class="max-h-20 max-w-24 rounded-lg" />
            <span v-if="imageError" role="alert" class="text-red-300">{{ imageError }}</span>
            <span v-else-if="preparing" role="status">Preparing image...</span>
            <span v-else :class="{ 'text-red-300': draft.length > MAX_CAPTION }">Caption {{ draft.length }}/{{ MAX_CAPTION }}</span>
            <button aria-label="Remove image" class="p-2 hover:text-white" @click="clearImage"><X :size="16" /></button>
          </div>
          <form class="relative flex items-end gap-1 mx-3 mb-4 phone:mb-3 sm:mx-5 bg-zinc-800 border border-white/5 rounded-xl p-2 focus-within:border-indigo-400/50" @submit.prevent="submit" @keydown.esc="pickerOpen = false">
            <input ref="fileInput" hidden type="file" accept="image/png,image/jpeg,image/webp" @change="attach(fileInput?.files?.[0]); fileInput!.value = ''" />
            <button type="button" title="Attach image" aria-label="Attach image" class="p-2 text-zinc-400 hover:text-white" @click="pickerOpen = false; fileInput?.click()"><ImagePlus :size="19" /></button>
            <textarea ref="composer" v-model="draft" aria-label="Private message" rows="1" :maxlength="image ? MAX_CAPTION : MAX_TEXT" :placeholder="`Message ${heading}`" class="min-w-0 flex-1 resize-none bg-transparent outline-none px-2 py-2 leading-5 max-h-36 [field-sizing:content]" @paste="paste" @focus="pickerOpen = false" @keydown.enter.exact="!$event.isComposing && ($event.preventDefault(), submit())" />
            <EmojiPickerPanel class="right-0 bottom-full mb-2" :open="pickerOpen" action="Close" @action="pickerOpen = false" @select="insertEmoji" />
            <button type="button" title="Pick an emoji" aria-label="Pick an emoji" :aria-expanded="pickerOpen" class="p-2 text-zinc-400 hover:text-white" @click="pickerOpen = !pickerOpen"><Smile :size="19" /></button>
            <button type="submit" aria-label="Send" class="p-2.5 rounded-lg text-white bg-indigo-600 hover:bg-indigo-500 disabled:bg-transparent disabled:text-zinc-500" :disabled="!canSend"><Send :size="16" /></button>
          </form>
        </section>
        <aside v-if="showMembers" class="overflow-y-auto border-l border-white/5 bg-zinc-950/60 p-4" :class="narrow ? 'flex-1' : 'w-56 shrink-0'">
          <h3 class="uppercase tracking-wider font-bold text-zinc-400 text-[11px] mb-3">Participants ({{ roster.length }})</h3>
          <details v-for="peer in roster" :key="peer" class="py-2">
            <summary class="flex items-center gap-2 cursor-pointer text-zinc-300 hover:text-white"><span class="avatar">{{ name(peer, latest).charAt(0).toUpperCase() }}</span><span class="truncate">{{ name(peer, latest) }}</span></summary>
            <p v-if="caution(peer)" class="mt-2 text-xs text-amber-300">{{ caution(peer) }}</p>
            <code class="block mt-2 text-xs text-indigo-300 break-all select-all">{{ peer }}</code>
          </details>
          <p class="mt-3 text-xs text-zinc-500">Select a participant to verify their identity fingerprint.</p>
        </aside>
      </div>
    </main>
  </div>
</template>

<style scoped>
.avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 2rem;
  height: 2rem;
  border-radius: 50%;
  font-weight: 700;
}
.avatar:not(.bg-zinc-700) {
  background: color-mix(in srgb, var(--color-indigo-500) 20%, transparent);
  color: var(--color-indigo-300);
}
</style>
