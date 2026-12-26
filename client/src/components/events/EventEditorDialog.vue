<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ImagePlus, X } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { useEventsStore } from '../../stores/events'
import {
  describeRecurrence, formatEventTime, fromDateInput, getTimeProblem, getTimeZone, MAX_DESCRIPTION, MAX_LOCATION, MAX_NAME, REMINDERS, toDateInput, type ServerEvent
} from '../../utils/events'
import { imageBlobToDataUrl } from '../../utils/imageWorkerClient'
import { nextStarts, RECURRENCES, type Recurrence } from '../../utils/recurrence'
import { isCallChannel } from '../../utils/voiceChannels'
import ChannelSelect from '../common/ChannelSelect.vue'
import ActionDialog from '../dialogs/ActionDialog.vue'
import DialogField from '../dialogs/DialogField.vue'

const HOUR = 3_600_000
const IMAGE_SIDE = 1024
const MAX_IMAGE_URL = 2 * 1024 * 1024 * 1.35
const props = defineProps<{ event?: ServerEvent }>()
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const store = useEventsStore()
const { event } = props
const hasStarted = event?.status === 'running'
const voiceChannels = computed(() => chat.channels.filter((channel) => isCallChannel(channel) && !channel.temporary_owner_id))

const name = ref(event?.name ?? '')
const description = ref(event?.description ?? '')
const isInVoice = ref(event ? event.channel_id !== null : voiceChannels.value.length > 0)
const channelId = ref(event?.channel_id ?? voiceChannels.value[0]?.id ?? '')
const location = ref(event?.location ?? '')
/** The next full hour that is not too soon. */
const firstStart = event?.starts_at ?? Math.ceil((Date.now() + HOUR / 2) / HOUR) * HOUR
const start = ref(toDateInput(firstStart))
const hasEnd = ref(!event || event.ends_at !== null)
const end = ref(toDateInput(event?.ends_at ?? firstStart + HOUR))
const recurrence = ref<Recurrence | null>(event?.recurrence ?? null)
const reminder = ref<number | null>(event ? event.reminder_minutes : 15)
const reminders = REMINDERS.some(([, minutes]) => minutes === reminder.value) ? REMINDERS : [...REMINDERS, [`${reminder.value} minutes before`, reminder.value] as [string, number]]

/** What was not changed keeps its exact moment. */
const readMoment = (value: string, original: number | null | undefined) => original && value === toDateInput(original) ? original : fromDateInput(value)
const startsAt = computed(() => readMoment(start.value, event?.starts_at))
const endsAt = computed(() => hasEnd.value ? readMoment(end.value, event?.ends_at) : null)
// The length stays when the start moves.
watch(startsAt, (next, previous) => {
  const until = fromDateInput(end.value)
  if (next !== null && previous !== null && until !== null && until > previous) end.value = toDateInput(until + next - previous)
})
/** With another start the event belongs to the time zone of whoever changed it. */
const isSameTime = computed(() => !!event && startsAt.value === event.starts_at && recurrence.value === event.recurrence)
const timeZone = computed(() => isSameTime.value ? event!.time_zone : getTimeZone())
const first = computed(() => isSameTime.value ? event!.first_starts_at : startsAt.value)
const recurrenceOptions = computed(() => RECURRENCES.map((value) => ({ value, label: first.value === null ? value : describeRecurrence(value, first.value, timeZone.value) })))
const following = computed(() => recurrence.value && first.value !== null && startsAt.value !== null
  ? nextStarts({ first: first.value, timeZone: timeZone.value, recurrence: recurrence.value }, startsAt.value, 3).map(formatEventTime).join(' · ') : '')
const timeProblem = computed(() => hasEnd.value && endsAt.value === null ? 'Choose when it ends'
  : getTimeProblem({ start: startsAt.value, end: endsAt.value, recurrence: recurrence.value, hasStarted }))

/** A data URL, null to have no picture, undefined to keep the one there is. */
const image = ref<string | null | undefined>(undefined)
const shownImage = computed(() => image.value === undefined ? event?.image_url ?? null : image.value)
const imageProblem = ref('')
const pickImage = async (change: Event) => {
  const input = change.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  imageProblem.value = ''
  try {
    // Animated pictures stay as they are.
    const url = await imageBlobToDataUrl(file, file.type === 'image/gif' ? {} : { maxSide: IMAGE_SIDE })
    if (!/^data:image\/(png|jpeg|gif);/.test(url)) imageProblem.value = 'The picture has to be a PNG, JPEG or GIF'
    else if (url.length > MAX_IMAGE_URL) imageProblem.value = 'The picture can have up to 2 MB'
    else image.value = url
  } catch {
    imageProblem.value = 'This picture could not be read'
  }
}

const save = async () => {
  if (!name.value.trim()) throw new Error('Give the event a name')
  if (isInVoice.value ? !channelId.value : !location.value.trim()) throw new Error('Say where it takes place')
  if (timeProblem.value) throw new Error(timeProblem.value)
  await store.save({
    name: name.value, description: description.value, channel_id: isInVoice.value ? channelId.value : null, location: isInVoice.value ? null : location.value,
    starts_at: startsAt.value!, ends_at: endsAt.value, time_zone: timeZone.value, recurrence: recurrence.value, reminder_minutes: reminder.value,
    ...(image.value === undefined ? {} : { image: image.value })
  }, event?.id)
}
const placeClass = (isActive: boolean) => ['flex-1 cursor-pointer rounded-lg px-3 py-2 text-center text-sm font-medium transition-colors has-focus-visible:ring-2 has-focus-visible:ring-indigo-400 phone:py-3',
  isActive ? 'bg-indigo-600 text-white' : 'text-zinc-400 hover:text-white']
</script>

<template>
  <ActionDialog :title="event ? 'Edit event' : 'Create event'" :action="event ? 'Save' : 'Create event'" :run="save" @close="emit('close')">
    <DialogField v-slot="{ id, fieldClass }" label="Name">
      <input :id="id" v-model="name" type="text" autofocus :maxlength="MAX_NAME" :class="fieldClass" />
    </DialogField>

    <fieldset>
      <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Place</legend>
      <div class="mb-2 flex gap-1 rounded-lg border border-white/5 bg-zinc-900 p-1">
        <label :class="placeClass(isInVoice)"><input v-model="isInVoice" type="radio" :value="true" class="sr-only" />Voice channel</label>
        <label :class="placeClass(!isInVoice)"><input v-model="isInVoice" type="radio" :value="false" class="sr-only" />Somewhere else</label>
      </div>
      <template v-if="isInVoice">
        <ChannelSelect v-if="voiceChannels.length" v-model="channelId" :channels="voiceChannels" label="Channel" />
        <p v-else class="text-sm text-zinc-500">There is no voice channel.</p>
        <p class="mt-1.5 text-xs text-zinc-500">Only members who can see the channel see the event.</p>
      </template>
      <DialogField v-else v-slot="{ id, fieldClass }" label="Where">
        <input :id="id" v-model="location" type="text" :maxlength="MAX_LOCATION" placeholder="An address, a link, a game…" :class="fieldClass" />
      </DialogField>
    </fieldset>

    <div class="grid grid-cols-2 gap-3 phone:grid-cols-1">
      <DialogField v-slot="{ id, fieldClass }" label="Start" :hint="hasStarted ? 'It has already started.' : undefined">
        <input :id="id" v-model="start" type="datetime-local" required :disabled="hasStarted" :class="fieldClass" class="disabled:opacity-50" />
      </DialogField>
      <div>
        <DialogField v-slot="{ id, fieldClass }" label="End">
          <input :id="id" v-model="end" type="datetime-local" :disabled="!hasEnd" :class="fieldClass" class="disabled:opacity-50" />
        </DialogField>
        <label class="mt-1.5 flex items-center gap-2 text-xs text-zinc-400 phone:min-h-11"><input v-model="hasEnd" type="checkbox" class="h-4 w-4 accent-indigo-500" />It has an end</label>
      </div>
    </div>
    <p v-if="timeProblem" class="text-xs text-amber-300" role="status">{{ timeProblem }}</p>

    <DialogField v-slot="{ id, fieldClass }" label="Repeats" :hint="following ? `Then ${following}` : undefined">
      <select :id="id" v-model="recurrence" :class="fieldClass">
        <option :value="null">Does not repeat</option>
        <option v-for="option in recurrenceOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
      </select>
    </DialogField>
    <DialogField v-slot="{ id, fieldClass }" label="Reminder">
      <select :id="id" v-model="reminder" :class="fieldClass"><option v-for="[label, minutes] in reminders" :key="label" :value="minutes">{{ label }}</option></select>
    </DialogField>

    <DialogField v-slot="{ id, fieldClass }" label="Description (optional)">
      <textarea :id="id" v-model="description" rows="3" :maxlength="MAX_DESCRIPTION" :class="fieldClass" class="resize-y" />
    </DialogField>

    <div>
      <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Picture (optional)</span>
      <div v-if="shownImage" class="relative mb-2">
        <img :src="shownImage" alt="" class="h-32 w-full rounded-lg object-cover" />
        <button type="button" class="absolute right-2 top-2 grid h-9 w-9 place-items-center rounded-lg bg-zinc-950/80 text-zinc-200 hover:text-white phone:h-11 phone:w-11" aria-label="Remove picture" @click="image = event?.image_url ? null : undefined"><X class="h-4 w-4" /></button>
      </div>
      <label class="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-zinc-800 px-3 py-2 text-sm font-medium text-zinc-100 transition-colors hover:bg-zinc-700 has-focus-visible:ring-2 has-focus-visible:ring-indigo-400 phone:min-h-11">
        <ImagePlus class="h-4 w-4" />{{ shownImage ? 'Choose another' : 'Choose a picture' }}
        <input type="file" accept="image/png,image/jpeg,image/gif" class="sr-only" @change="pickImage" />
      </label>
      <p v-if="imageProblem" class="mt-1.5 text-xs text-red-400" role="alert">{{ imageProblem }}</p>
    </div>
  </ActionDialog>
</template>
