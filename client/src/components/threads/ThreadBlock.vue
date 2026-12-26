<script setup lang="ts">
import { computed } from 'vue'
import { Archive, ChevronRight, Lock, MessageSquareText } from 'lucide-vue-next'
import type { Message } from '../../stores/chat'
import { useChatStore } from '../../stores/chat'
import { openThread, openThreadMenu } from '../../ui/threads'
import { formatMoment } from '../../utils/dateText'
import { describeCount } from '../../utils/threadListCore'

const props = defineProps<{ message: Message }>()
const chat = useChatStore()
const thread = computed(() => props.message.thread!)
const unread = computed(() => chat.unreadChannelIds.has(thread.value.id))
</script>

<template>
  <button
    type="button"
    class="mt-1.5 flex max-w-full items-center gap-2.5 rounded-lg border border-white/5 bg-zinc-900/50 px-3 py-2 text-left transition-colors hover:border-white/10 hover:bg-zinc-900 sm:max-w-[420px] touch:min-h-11"
    :aria-label="`Open the thread ${thread.name}, ${describeCount(thread, false)}`"
    @click="openThread(thread)"
    @contextmenu="openThreadMenu($event, thread)"
  >
    <MessageSquareText class="h-4 w-4 shrink-0 text-indigo-300" />
    <span class="min-w-0 flex-1">
      <span class="flex items-center gap-1.5">
        <span class="truncate text-[13px] font-semibold text-zinc-200">{{ thread.name }}</span>
        <span v-if="unread" class="h-2 w-2 shrink-0 rounded-full bg-white" title="Unread"></span>
        <Lock v-if="thread.locked" class="h-3 w-3 shrink-0 text-zinc-500" aria-label="Locked" />
        <Archive v-if="thread.archived" class="h-3 w-3 shrink-0 text-zinc-500" aria-label="Archived" />
      </span>
      <span class="block truncate text-xs text-zinc-500">
        <span class="font-medium text-indigo-300">{{ describeCount(thread, false) }}</span><template v-if="thread.message_count"> · last activity {{ formatMoment(thread.last_activity_at) }}</template>
      </span>
    </span>
    <ChevronRight class="h-4 w-4 shrink-0 text-zinc-500" />
  </button>
</template>
