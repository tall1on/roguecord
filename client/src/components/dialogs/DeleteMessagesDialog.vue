<script setup lang="ts">
import { computed } from 'vue'
import { useBulkDelete } from '../../composables/useBulkDelete'
import { stopMessageSelection } from '../../ui/messageTools'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ channelId: string; messageIds: string[] }>()
const emit = defineEmits<{ close: [] }>()

const { busy, error, bulkDelete } = useBulkDelete(props.channelId)
const label = computed(() => props.messageIds.length === 1 ? '1 message' : `${props.messageIds.length} messages`)
const submit = async () => {
  if (!(await bulkDelete({ message_ids: props.messageIds }))) return
  stopMessageSelection()
  emit('close')
}
</script>

<template>
  <DialogFrame :title="`Delete ${label}?`" description="Their files are deleted too. This cannot be undone." @close="emit('close')">
    <p v-if="error" class="text-sm text-red-400" role="alert">{{ error }}</p>
    <template #actions>
      <button type="button" class="px-2 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Cancel</button>
      <button type="button" class="rounded-lg bg-red-500 px-5 py-2 font-medium text-white shadow-xs transition-colors enabled:hover:bg-red-600 disabled:opacity-50" :disabled="busy" @click="submit">{{ busy ? 'Deleting...' : 'Delete' }}</button>
    </template>
  </DialogFrame>
</template>
