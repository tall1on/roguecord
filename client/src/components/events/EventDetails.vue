<script setup lang="ts">
import { computed, ref } from 'vue'
import { CalendarPlus, Link, Pencil, Play, Share2, SkipForward, Square, Trash2, Users, XCircle } from 'lucide-vue-next'
import { usePagedList } from '../../composables/usePagedList'
import { useChatStore } from '../../stores/chat'
import { type EventAction, useEventsStore } from '../../stores/events'
import { useMessageTextStore } from '../../stores/messageText'
import { openEventEditor, openShareEvent } from '../../ui/eventDialogs'
import { goToChannel } from '../../ui/navigation'
import { notify } from '../../ui/notices'
import { createCalendarFileInWorker } from '../../utils/chatViewWorkerClient'
import { calendarFileName, createEventLink, describeRecurrence, formatEventTime, getFollowingStarts, isOpenEvent, REMINDERS, type ServerEvent } from '../../utils/events'
import { renderMessageHtml } from '../../utils/messageHtml'
import MessageText from '../chat/MessageText.vue'
import PersonRow from '../common/PersonRow.vue'
import PagedList from '../settings/server/PagedList.vue'
import EventPlace from './EventPlace.vue'
import EventStatusLine from './EventStatusLine.vue'
import InterestButton from './InterestButton.vue'

const EARLY_MS = 12 * 3_600_000
const props = defineProps<{ event: ServerEvent }>()
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const store = useEventsStore()
const messageText = useMessageTextStore()
const isOpen = computed(() => isOpenEvent(props.event))
const canChange = computed(() => store.canChange(props.event))
const creator = computed(() => chat.users.find(({ id }) => id === props.event.creator_id)?.username ?? 'Unknown member')
const description = computed(() => props.event.description ? renderMessageHtml(props.event.description, messageText.namesIn([props.event.description])) : '')
const following = computed(() => isOpen.value ? getFollowingStarts(props.event, 3).map(formatEventTime).join(' · ') : '')
const reminder = computed(() => props.event.reminder_minutes === null ? '' : REMINDERS.find(([, minutes]) => minutes === props.event.reminder_minutes)?.[0] ?? `${props.event.reminder_minutes} minutes before`)
const link = computed(() => createEventLink(store.address, props.event.id))

const problem = ref('')
const busy = ref(false)
const run = async (action: () => Promise<unknown>) => {
  if (busy.value) return
  busy.value = true
  problem.value = ''
  try {
    await action()
  } catch (reason) {
    problem.value = reason instanceof Error ? reason.message : 'This did not work'
  } finally {
    busy.value = false
  }
}
const QUESTIONS: Partial<Record<EventAction, string>> = {
  skip: 'Leave out the next time? Everybody who is interested is told.', cancel: 'Cancel this event? Everybody who is interested is told.', end: 'End this event now?'
}
const act = (action: EventAction) => {
  const question = action === 'cancel' && props.event.recurrence ? 'Cancel this event with all its times? Everybody who is interested is told.' : QUESTIONS[action]
  if (!question || confirm(question)) void run(() => store.act(props.event, action))
}
const erase = () => { if (confirm('Delete this event for good?')) void run(() => store.erase(props.event)) }

const actions = computed(() => canChange.value ? [
  ...(isOpen.value ? [{ id: 'edit', label: 'Edit', icon: Pencil, run: () => openEventEditor(props.event) }] : []),
  ...(props.event.status === 'planned' && props.event.starts_at - Date.now() < EARLY_MS ? [{ id: 'start', label: 'Start now', icon: Play, run: () => act('start') }] : []),
  ...(props.event.status === 'running' ? [{ id: 'end', label: 'End', icon: Square, run: () => act('end') }] : []),
  ...(props.event.status === 'planned' && props.event.recurrence ? [{ id: 'skip', label: 'Skip next', icon: SkipForward, run: () => act('skip') }] : []),
  ...(isOpen.value ? [{ id: 'cancel', label: 'Cancel event', icon: XCircle, danger: true, run: () => act('cancel') }] : [{ id: 'delete', label: 'Delete', icon: Trash2, danger: true, run: erase }])
] : [])

const copyLink = async () => {
  try {
    await navigator.clipboard.writeText(link.value)
    notify('Link copied')
  } catch {
    problem.value = `Could not copy the link: ${link.value}`
  }
}
const saveCalendarFile = () => run(async () => {
  const { event } = props
  const text = await createCalendarFileInWorker({
    id: event.id, name: event.name, first_starts_at: event.first_starts_at, starts_at: event.starts_at, ends_at: event.ends_at, time_zone: event.time_zone,
    recurrence: event.recurrence, reminder_minutes: event.reminder_minutes, status: event.status, description: messageText.toPlain(event.description), url: link.value,
    place: event.channel_id ? `${chat.channels.find(({ id }) => id === event.channel_id)?.name ?? 'Voice channel'} (${chat.server?.title ?? 'Roguecord'})` : event.location ?? ''
  })
  const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = calendarFileName(event.name)
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
})
const join = () => {
  goToChannel(props.event.channel_id!)
  emit('close')
}

const showsMembers = ref(false)
const members = usePagedList<{ user_id: string; username: string }>({
  ask: 'get_event_members',
  answer: 'event_members',
  params: () => ({ event_id: props.event.id }),
  items: (payload) => payload.members,
  next: ({ next }) => next === null ? null : { after: next }
})
const toggleMembers = () => {
  showsMembers.value = !showsMembers.value
  if (showsMembers.value) void members.load()
}
const quietClass = 'flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white disabled:opacity-50 phone:min-h-11'
</script>

<template>
  <div class="space-y-4">
    <img v-if="event.image_url" :src="event.image_url" alt="" class="max-h-60 w-full rounded-xl object-cover" />
    <div class="space-y-2">
      <EventStatusLine :event="event" />
      <EventPlace :event="event" />
      <p v-if="event.recurrence" class="text-xs text-zinc-400">{{ describeRecurrence(event.recurrence, event.first_starts_at, event.time_zone) }}<template v-if="following">. Then {{ following }}</template></p>
      <p class="text-xs text-zinc-400">Planned by {{ creator }}<template v-if="reminder && isOpen"> · Reminder: {{ reminder }}</template></p>
    </div>
    <MessageText v-if="description" :html="description" />

    <div class="flex flex-wrap items-center gap-2">
      <button v-if="event.status === 'running' && event.channel_id" type="button" class="rounded-lg bg-green-500 px-3 py-2 text-sm font-medium text-white hover:brightness-110 phone:min-h-11" @click="join">Join voice</button>
      <InterestButton :event="event" @problem="problem = $event" />
      <template v-if="isOpen">
        <button type="button" :class="quietClass" :disabled="busy" title="For the calendar of your device" @click="saveCalendarFile"><CalendarPlus class="h-4 w-4" />Calendar file</button>
        <button type="button" :class="quietClass" @click="openShareEvent(event)"><Share2 class="h-4 w-4" />Share</button>
        <button type="button" :class="quietClass" @click="copyLink"><Link class="h-4 w-4" />Copy link</button>
      </template>
    </div>
    <p v-if="problem" class="text-sm text-rose-300 [overflow-wrap:anywhere]" role="alert">{{ problem }}</p>

    <section>
      <button type="button" class="flex items-center gap-2 rounded-lg py-2 text-sm font-medium text-zinc-300 hover:text-white phone:min-h-11" :aria-expanded="showsMembers" @click="toggleMembers">
        <Users class="h-4 w-4" />{{ event.interested }} interested<span class="text-xs text-zinc-500">{{ showsMembers ? 'Hide' : 'Show' }}</span>
      </button>
      <div v-if="showsMembers" class="mt-1">
        <PagedList :list="members" empty="Nobody yet.">
          <PersonRow v-for="member in members.entries.value" :key="member.user_id" :user-id="member.user_id" :name="member.username" />
        </PagedList>
      </div>
    </section>

    <div v-if="actions.length" class="flex flex-wrap gap-2 border-t border-white/5 pt-3">
      <button v-for="action in actions" :key="action.id" type="button" :class="[quietClass, 'danger' in action && 'text-red-400!']" :disabled="busy" @click="action.run()">
        <component :is="action.icon" class="h-4 w-4" />{{ action.label }}
      </button>
    </div>
  </div>
</template>
