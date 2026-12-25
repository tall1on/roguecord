<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { usePagedList } from '../../../composables/usePagedList'
import { usePhonePane } from '../../../composables/usePhonePane'
import { getModerationItems } from '../../../features/moderation'
import { useChatStore } from '../../../stores/chat'
import { useMessageTextStore } from '../../../stores/messageText'
import { useModerationStore } from '../../../stores/moderation'
import { jumpToMessage } from '../../../ui/messageNavigation'
import { serverSettingsSection } from '../../../ui/settings'
import { formatMoment } from '../../../utils/dateText'
import PagedList from './PagedList.vue'

type Person = { id: string; name: string | null }
type Complaint = {
  id: number; target: Person; reporter: Person; reason: string; status: 'open' | 'resolved' | 'dismissed'; handler_name: string | null
  handled_at: number | null; created_at: number
  message: { id: string; channel_id: string; content: string | null; attachments: number; exists: boolean } | null
}

const chatStore = useChatStore()
const moderation = useModerationStore()
const messageText = useMessageTextStore()
const { openContent } = usePhonePane()
const closed = ref(false)
const working = ref<number | null>(null)
const error = ref('')

const list = usePagedList<Complaint>({
  ask: 'get_complaints',
  answer: 'complaints_list',
  params: () => ({ closed: closed.value }),
  items: (payload) => payload.complaints,
  next: (payload) => payload.has_more ? { before: payload.complaints.at(-1).id } : null
})
watch([closed, () => moderation.openComplaints], () => list.load())
onMounted(() => list.load())

const attempt = async (complaint: Complaint, run: () => Promise<unknown>) => {
  if (working.value !== null) return
  working.value = complaint.id
  error.value = ''
  try {
    await run()
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'This did not work'
  } finally {
    working.value = null
  }
}

const close = (complaint: Complaint, status: 'resolved' | 'dismissed') => attempt(complaint, () =>
  chatStore.request('close_complaint', { complaint_id: complaint.id, status }, (message) =>
    message?.type === 'complaint_closed' && message.payload?.complaint_id === complaint.id ? true : null))

const showMessage = (complaint: Complaint) => attempt(complaint, async () => {
  serverSettingsSection.value = null
  openContent()
  await jumpToMessage(complaint.message!.channel_id, complaint.message!.id)
})

const itemsFor = (complaint: Complaint) => {
  const user = chatStore.users.find(({ id }) => id === complaint.target.id)
  return user ? getModerationItems(user) : []
}
const buttonClass = 'rounded-lg bg-zinc-800 px-3 py-2 text-sm font-medium transition-colors enabled:hover:bg-zinc-700 disabled:opacity-50'
</script>

<template>
  <div class="max-w-3xl pb-6">
    <div class="mb-4 flex gap-1" role="group" aria-label="Which complaints">
      <button v-for="option in [false, true]" :key="String(option)" type="button" class="rounded-lg px-3 py-2 text-sm font-medium transition-colors" :class="closed === option ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-white'" :aria-pressed="closed === option" @click="closed = option">{{ option ? 'Closed' : 'Open' }}</button>
    </div>
    <p v-if="error" class="mb-3 text-sm text-rose-300" role="alert">{{ error }}</p>
    <PagedList :list="list" :empty="closed ? 'No complaint was closed yet.' : 'There are no open complaints.'">
      <li v-for="complaint in list.entries.value" :key="complaint.id" class="rounded-xl border border-white/5 bg-zinc-900 p-4 text-sm">
        <div class="flex items-baseline gap-3">
          <p class="min-w-0 flex-1 break-words text-zinc-300">
            <span class="font-semibold text-white">{{ complaint.target.name ?? 'A former member' }}</span> was reported by
            <span class="font-semibold text-white">{{ complaint.reporter.name ?? 'a former member' }}</span>
          </p>
          <time class="shrink-0 text-xs text-zinc-500" :datetime="new Date(complaint.created_at).toISOString()">{{ formatMoment(complaint.created_at) }}</time>
        </div>
        <p class="mt-1 whitespace-pre-wrap break-words text-zinc-200">{{ complaint.reason }}</p>
        <blockquote v-if="complaint.message" class="mt-2 border-l-2 border-zinc-700 pl-3 text-zinc-400">
          <p v-if="complaint.message.content" class="line-clamp-6 whitespace-pre-wrap break-words">{{ messageText.toPlain(complaint.message.content) }}</p>
          <p v-if="complaint.message.attachments" class="text-xs text-zinc-500">{{ complaint.message.attachments === 1 ? '1 file' : `${complaint.message.attachments} files` }}</p>
          <p v-if="!complaint.message.exists" class="text-xs text-zinc-500">The message was deleted.</p>
        </blockquote>
        <p v-if="complaint.status !== 'open'" class="mt-2 text-xs text-zinc-500">
          {{ complaint.status === 'resolved' ? 'Resolved' : 'Dismissed' }}<template v-if="complaint.handler_name"> by {{ complaint.handler_name }}</template><template v-if="complaint.handled_at">, {{ formatMoment(complaint.handled_at) }}</template>
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button v-if="complaint.message?.exists" type="button" class="text-white" :class="buttonClass" @click="showMessage(complaint)">Open message</button>
          <template v-if="complaint.status === 'open'">
            <button v-for="item in itemsFor(complaint)" :key="item.id" type="button" :class="[buttonClass, item.danger ? 'text-red-400' : 'text-white']" @click="item.run?.()">{{ item.label }}</button>
            <button type="button" class="ml-auto text-white phone:ml-0" :class="buttonClass" :disabled="working === complaint.id" @click="close(complaint, 'dismissed')">Dismiss</button>
            <button type="button" class="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:opacity-50" :disabled="working === complaint.id" @click="close(complaint, 'resolved')">Mark as resolved</button>
          </template>
        </div>
      </li>
    </PagedList>
  </div>
</template>
