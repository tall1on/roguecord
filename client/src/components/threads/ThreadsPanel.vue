<script setup lang="ts">
import { computed, ref } from 'vue'
import { BellRing, Lock, Plus } from 'lucide-vue-next'
import { usePhoneLayout } from '../../composables/usePhoneLayout'
import { useThreadList } from '../../composables/useThreadList'
import { useChatStore, type Channel, type Thread } from '../../stores/chat'
import { messagePanel } from '../../ui/messageTools'
import { openNewThread, openThread, openThreadMenu } from '../../ui/threads'
import { formatMoment } from '../../utils/dateText'
import { describeCount } from '../../utils/threadListCore'
import { canCreateThread } from '../../utils/threadRights'
import SearchInput from '../common/SearchInput.vue'

/** The channel that the threads belong to. */
const props = defineProps<{ channel: Channel }>()

const chat = useChatStore()
const isPhone = usePhoneLayout()
const archived = ref(false)
const search = ref('')
const { threads, loading, error, hasMore, more } = useThreadList(() => props.channel.id, () => ({ archived: archived.value, search: search.value, tagIds: [], sort: 'activity' }))

const names = computed(() => new Map(chat.users.map(({ id, username }) => [id, username])))
const open = (thread: Thread) => {
  if (isPhone.value) messagePanel.value = null
  openThread(thread)
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="shrink-0 space-y-3 border-b border-white/5 p-3">
      <div class="flex items-center gap-2">
        <SearchInput v-model="search" class="min-w-0 flex-1" label="Search threads" />
        <button v-if="canCreateThread(channel)" type="button" class="flex min-h-9 shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 text-sm font-medium text-white hover:bg-indigo-500 touch:min-h-11" @click="openNewThread(channel)">
          <Plus class="h-4 w-4" />New
        </button>
      </div>
      <div class="flex gap-1" role="group" aria-label="Which threads">
        <button
          v-for="[value, label] in [[false, 'Active'], [true, 'Archived']] as const"
          :key="label"
          type="button"
          class="rounded-lg px-3 py-1.5 text-sm font-medium transition-colors touch:min-h-11"
          :class="archived === value ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
          :aria-pressed="archived === value"
          @click="archived = value"
        >{{ label }}</button>
      </div>
    </div>

    <div class="custom-scrollbar min-h-0 flex-1 space-y-1 overflow-y-auto p-2" :aria-busy="loading">
      <p v-if="error" class="px-2 text-xs text-red-400" role="alert">{{ error }}</p>
      <button
        v-for="thread in threads"
        :key="thread.id"
        type="button"
        class="block w-full rounded-lg px-3 py-2 text-left transition-colors hover:bg-zinc-900"
        :class="chat.activeMainPanel.channelId === thread.id ? 'bg-zinc-800/80' : ''"
        :aria-current="chat.activeMainPanel.channelId === thread.id ? 'page' : undefined"
        @click="open(thread)"
        @contextmenu="openThreadMenu($event, thread)"
      >
        <span class="flex items-center gap-1.5">
          <span class="truncate text-sm font-semibold text-zinc-200">{{ thread.name }}</span>
          <span v-if="chat.unreadChannelIds.has(thread.id)" class="h-2 w-2 shrink-0 rounded-full bg-white" title="Unread"></span>
          <Lock v-if="thread.locked" class="h-3 w-3 shrink-0 text-zinc-500" aria-label="Locked" />
          <BellRing v-if="chat.followedThreadIds.has(thread.id)" class="ml-auto h-3.5 w-3.5 shrink-0 text-indigo-300" aria-label="You follow this thread" />
        </span>
        <span class="mt-0.5 block truncate text-xs text-zinc-500">{{ names.get(thread.creator_id) ?? 'Former member' }} · {{ describeCount(thread, false) }} · {{ formatMoment(thread.last_activity_at) }}</span>
      </button>
      <button v-if="hasMore" type="button" class="w-full rounded-lg border border-white/5 bg-zinc-900 py-2 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-50 phone:py-3" :disabled="loading" @click="more">{{ loading ? 'Loading...' : 'Show more' }}</button>
      <p v-else-if="!threads.length && !error" class="px-4 py-6 text-center text-sm text-zinc-500" role="status">
        <template v-if="loading">Loading...</template>
        <template v-else-if="search.trim()">No threads found.</template>
        <template v-else-if="archived">No archived threads.</template>
        <template v-else>No active threads.<template v-if="canCreateThread(channel)"> Start one here, or from the menu of a message.</template></template>
      </p>
    </div>
  </div>
</template>
