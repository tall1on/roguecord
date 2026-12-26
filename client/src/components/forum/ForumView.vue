<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { LayoutGrid, LayoutList, MessagesSquare, Plus, Users } from 'lucide-vue-next'
import { useThreadList } from '../../composables/useThreadList'
import { useChatStore, type Channel } from '../../stores/chat'
import { navigationNotice } from '../../ui/messageNavigation'
import { openNewThread } from '../../ui/threads'
import { MAX_TAGS_PER_POST } from '../../utils/channelRules'
import { storedRef } from '../../utils/preferences'
import { canCreateThread } from '../../utils/threadRights'
import ChannelTopic from '../chat/ChannelTopic.vue'
import SearchInput from '../common/SearchInput.vue'
import PhoneBackButton from '../layout/PhoneBackButton.vue'
import TagPicker from '../threads/TagPicker.vue'
import ForumPost from './ForumPost.vue'

const props = defineProps<{ channel: Channel }>()
defineEmits<{ 'open-members': [] }>()

const chat = useChatStore()
const view = storedRef<'list' | 'cards'>('settings:forum:view', 'list')
const sort = storedRef<'activity' | 'created'>('settings:forum:sort', 'activity')
const search = ref('')
const chosenTags = ref<string[]>([])
const tags = computed(() => props.channel.tags ?? [])
/** Without those that were deleted meanwhile. */
const tagIds = computed(() => chosenTags.value.filter((id) => tags.value.some((tag) => tag.id === id)))
const isFiltered = computed(() => !!search.value.trim() || tagIds.value.length > 0)

const { threads, starters, loading, error, hasMore, more } = useThreadList(() => props.channel.id, () => ({ search: search.value, tagIds: tagIds.value, sort: sort.value }))
watch(() => props.channel.id, () => {
  search.value = ''
  chosenTags.value = []
})
const canRead = computed(() => chat.canInChannel(props.channel.id, 'read_message_history'))
const canPost = computed(() => canCreateThread(props.channel))
const views = [{ id: 'list', label: 'List', icon: LayoutList }, { id: 'cards', label: 'Cards', icon: LayoutGrid }] as const
</script>

<template>
  <header class="relative z-10 flex h-12 shrink-0 items-center gap-2 border-b border-white/5 bg-zinc-950/80 px-4 shadow-xs backdrop-blur-md phone:h-14">
    <PhoneBackButton />
    <div class="flex min-w-0 flex-1 items-center gap-3 phone:flex-col phone:items-start phone:gap-0">
      <h2 class="flex min-w-0 max-w-full items-center text-[15px] font-bold text-white">
        <MessagesSquare class="mr-1.5 h-4 w-4 shrink-0 text-zinc-500" />
        <span class="truncate">{{ channel.name }}</span>
      </h2>
      <ChannelTopic :channel="channel" />
    </div>
    <button v-if="canPost" type="button" class="flex min-h-9 shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 text-sm font-medium text-white hover:bg-indigo-500 phone:min-h-11" @click="openNewThread(channel)">
      <Plus class="h-4 w-4" />New post
    </button>
    <button type="button" class="-mr-2 grid h-11 w-11 shrink-0 place-items-center rounded-xl text-zinc-400 hover:text-white lg:hidden" title="Members" aria-label="Show members" @click="$emit('open-members')"><Users class="h-5 w-5" /></button>
  </header>

  <div class="shrink-0 space-y-2.5 border-b border-white/5 px-4 py-3 phone:px-3">
    <div class="flex flex-wrap items-center gap-2">
      <SearchInput v-model="search" class="min-w-0 flex-1 basis-48 phone:basis-28" label="Search posts by title" />
      <select v-model="sort" class="min-h-9 rounded-lg border border-white/10 bg-zinc-950 px-2 text-sm font-medium text-zinc-200 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50 touch:min-h-11" aria-label="Sort by">
        <option value="activity">Recent activity</option>
        <option value="created">Newest posts</option>
      </select>
      <div class="flex shrink-0 rounded-lg border border-white/10 p-0.5" role="group" aria-label="Show as">
        <button
          v-for="entry in views"
          :key="entry.id"
          type="button"
          class="grid h-8 w-8 place-items-center rounded-md transition-colors touch:h-10 touch:w-10"
          :class="view === entry.id ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-white'"
          :title="entry.label"
          :aria-label="entry.label"
          :aria-pressed="view === entry.id"
          @click="view = entry.id"
        ><component :is="entry.icon" class="h-4 w-4" /></button>
      </div>
    </div>
    <TagPicker v-if="tags.length" v-model="chosenTags" :tags="tags" label="Only posts with these tags" :max="MAX_TAGS_PER_POST" />
  </div>

  <p v-if="navigationNotice" class="shrink-0 px-4 pt-3 text-xs font-medium text-amber-200" role="status">{{ navigationNotice }}</p>
  <div class="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-4 phone:p-3" :aria-busy="loading">
    <p v-if="error" class="mb-3 text-sm text-red-400" role="alert">{{ error }}</p>
    <ul :class="view === 'cards' ? 'grid grid-cols-[repeat(auto-fill,minmax(min(15rem,100%),1fr))] gap-3' : 'space-y-2'">
      <li v-for="thread in threads" :key="thread.id" class="min-w-0">
        <ForumPost :thread="thread" :starter="canRead ? starters.get(thread.id) : undefined" :tags="tags" :view="view" :sort="sort" />
      </li>
    </ul>
    <button v-if="hasMore" type="button" class="mt-3 w-full rounded-lg border border-white/5 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-50 touch:min-h-11" :disabled="loading" @click="more">{{ loading ? 'Loading...' : 'Show more' }}</button>
    <div v-else-if="!threads.length && !error" class="mx-auto max-w-md py-12 text-center text-sm text-zinc-500" role="status">
      <template v-if="loading">Loading...</template>
      <template v-else-if="isFiltered">No posts found.</template>
      <template v-else>
        <MessagesSquare class="mx-auto mb-3 h-10 w-10 text-zinc-600" />
        <p>There are no posts yet.{{ canPost ? ' Write the first one.' : '' }}</p>
      </template>
    </div>
  </div>
  <p v-if="chat.ownTimeout" class="shrink-0 border-t border-white/5 px-4 py-2 text-xs text-amber-200">You cannot post while you are timed out.</p>
</template>
