<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted } from 'vue'
import { Trash2 } from 'lucide-vue-next'
import { openDialog, openDialogs } from '../../ui/dialogs'
import { openedMenu } from '../../ui/menus'
import { MAX_SELECTED_MESSAGES, selectedMessages, stopMessageSelection } from '../../ui/messageTools'

const DeleteMessagesDialog = defineAsyncComponent(() => import('../dialogs/DeleteMessagesDialog.vue'))
const props = defineProps<{ channelId: string }>()

const count = computed(() => selectedMessages.value.length)
const remove = () => openDialog(DeleteMessagesDialog, { channelId: props.channelId, messageIds: selectedMessages.value.map((message) => message.id) })

const onKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && !openDialogs.length && !openedMenu.value) stopMessageSelection()
}
onMounted(() => document.addEventListener('keydown', onKeydown))
onUnmounted(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="shrink-0 p-4 pt-1 phone:p-3 phone:pt-1">
    <div class="flex flex-wrap items-center gap-2 rounded-lg border border-red-500/20 bg-zinc-900 px-3 py-2" role="toolbar" aria-label="Selected messages">
      <p class="min-w-0 flex-1 text-sm text-zinc-300" role="status">
        <span class="font-semibold text-white">{{ count }}</span> selected<span v-if="count >= MAX_SELECTED_MESSAGES"> (the most at once)</span>
        <span class="text-xs text-zinc-500 touch:hidden"> · Shift selects a range</span>
      </p>
      <button type="button" class="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-zinc-800 hover:text-white phone:py-2.5" @click="stopMessageSelection">Cancel</button>
      <button type="button" class="flex items-center gap-1.5 rounded-lg bg-red-500 px-3 py-1.5 text-sm font-medium text-white enabled:hover:bg-red-600 disabled:opacity-50 phone:py-2.5" :disabled="!count" @click="remove">
        <Trash2 class="h-4 w-4" />Delete
      </button>
    </div>
  </div>
</template>
