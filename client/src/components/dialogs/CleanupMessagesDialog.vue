<script setup lang="ts">
import { computed, ref } from 'vue'
import { useBulkDelete } from '../../composables/useBulkDelete'
import type { Channel } from '../../stores/chat'
import MemberPicker from '../common/MemberPicker.vue'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ channel: Channel }>()
const emit = defineEmits<{ close: [] }>()

const MAX_COUNT = 1000
const times = [
  { hours: null, label: 'Any time' }, { hours: 1, label: 'Last hour' }, { hours: 24, label: 'Last 24 hours' },
  { hours: 24 * 7, label: 'Last 7 days' }, { hours: 24 * 30, label: 'Last 30 days' }
]

const mode = ref<'latest' | 'member'>('latest')
const count = ref<number | ''>(20)
const authorId = ref<string | null>(null)
const hours = ref<number | null>(24)
const result = ref('')
const { busy, error, bulkDelete } = useBulkDelete(props.channel.id)
const valid = computed(() => mode.value === 'member' ? !!authorId.value : Number.isInteger(count.value) && Number(count.value) >= 1 && Number(count.value) <= MAX_COUNT)

const submit = async () => {
  if (!valid.value) return
  result.value = ''
  const answer = await bulkDelete({
    ...(mode.value === 'member' ? { user_id: authorId.value } : { count: count.value }),
    ...(mode.value === 'member' && hours.value ? { within_hours: hours.value } : {})
  })
  if (!answer) return
  const deleted = answer.deleted === 1 ? '1 message was deleted.' : `${answer.deleted} messages were deleted.`
  result.value = [
    answer.deleted ? deleted : 'There was nothing to delete.',
    answer.skipped ? `${answer.skipped} stayed, because their authors are not below your highest role.` : '',
    answer.more ? 'There are more. Delete again to continue.' : ''
  ].filter(Boolean).join(' ')
}
</script>

<template>
  <DialogFrame :title="`Clean up #${channel.name}`" description="Deletes messages and their files for everybody. This cannot be undone." @close="emit('close')">
    <form id="cleanup-messages" class="space-y-4 text-sm" @submit.prevent="submit">
      <fieldset class="space-y-3">
        <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">What to delete</legend>
        <label class="flex cursor-pointer items-center gap-3 text-zinc-200"><input v-model="mode" type="radio" value="latest" class="h-4 w-4 accent-indigo-500" />The last messages in the channel</label>
        <label class="flex cursor-pointer items-center gap-3 text-zinc-200"><input v-model="mode" type="radio" value="member" class="h-4 w-4 accent-indigo-500" />Messages of one member</label>
      </fieldset>
      <label v-if="mode === 'latest'" class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">How many</span>
        <input v-model.number="count" type="number" min="1" :max="MAX_COUNT" step="1" inputmode="numeric" class="w-full rounded-lg border border-white/5 bg-zinc-900 px-2.5 py-2 text-white outline-hidden focus:ring-1 focus:ring-indigo-500" />
        <span class="mt-1 block text-xs text-zinc-500">Up to {{ MAX_COUNT }}</span>
      </label>
      <!-- Space for the suggestions, which would be cut off otherwise. -->
      <div v-else class="min-h-52 space-y-4">
        <div>
          <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">When</span>
          <select v-model="hours" aria-label="When" class="w-full rounded-lg border border-white/5 bg-zinc-900 px-2 py-2 text-white outline-hidden focus:ring-1 focus:ring-indigo-500">
            <option v-for="time in times" :key="time.label" :value="time.hours">{{ time.label }}</option>
          </select>
        </div>
        <div>
          <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Member</span>
          <MemberPicker v-model="authorId" label="Member" placeholder="Name" />
        </div>
      </div>
      <p v-if="error" class="text-red-400" role="alert">{{ error }}</p>
      <p v-if="result" class="text-zinc-300" role="status">{{ result }}</p>
    </form>
    <template #actions>
      <button type="button" class="px-2 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">{{ result ? 'Close' : 'Cancel' }}</button>
      <button type="submit" form="cleanup-messages" class="rounded-lg bg-red-500 px-5 py-2 font-medium text-white shadow-xs transition-colors enabled:hover:bg-red-600 disabled:opacity-50" :disabled="busy || !valid">{{ busy ? 'Deleting...' : 'Delete' }}</button>
    </template>
  </DialogFrame>
</template>
