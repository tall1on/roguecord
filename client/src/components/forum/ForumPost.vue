<script setup lang="ts">
import { computed } from 'vue'
import { Archive, BellRing, Lock, MessageSquareText, Pin } from 'lucide-vue-next'
import { useChatStore, type ForumTag, type Message, type Thread } from '../../stores/chat'
import { useMessageTextStore } from '../../stores/messageText'
import { openThread, openThreadMenu } from '../../ui/threads'
import { isInlineImageAttachment } from '../../utils/chatViewCore'
import { formatMoment } from '../../utils/dateText'
import { describeCount } from '../../utils/threadListCore'
import AppAvatar from '../common/AppAvatar.vue'
import MentionBadge from '../common/MentionBadge.vue'
import { useUnreadMentionsStore } from '../../stores/unreadMentions'
import ThreadTag from '../threads/ThreadTag.vue'

const props = defineProps<{
  thread: Thread
  /** The first message, if the member may read it. */
  starter?: Message
  tags: readonly ForumTag[]
  view: 'list' | 'cards'
  /** What the time on the post says. */
  sort: 'activity' | 'created'
}>()

const chat = useChatStore()
const messageText = useMessageTextStore()
const unreadMentions = useUnreadMentionsStore()
const author = computed(() => chat.users.find(({ id }) => id === props.thread.creator_id) ?? props.starter?.user)
const authorName = computed(() => author.value?.username ?? 'Former member')
const ownTags = computed(() => props.tags.filter(({ id }) => props.thread.tag_ids.includes(id)))
const text = computed(() => props.starter ? messageText.toPlain(props.starter.content, { preview: true }) : '')
const image = computed(() => props.starter?.attachments?.find((attachment) => attachment.url && isInlineImageAttachment(attachment))?.url ?? null)
const time = computed(() => formatMoment(props.sort === 'activity' ? props.thread.last_activity_at : props.thread.created_at))
const unread = computed(() => chat.unreadChannelIds.has(props.thread.id))
</script>

<template>
  <button
    type="button"
    class="group flex w-full min-w-0 overflow-hidden rounded-xl border border-white/5 bg-zinc-900/50 text-left transition-colors hover:border-white/10 hover:bg-zinc-900 focus-visible:outline-2 focus-visible:outline-indigo-400"
    :class="view === 'cards' ? 'h-full flex-col' : 'items-stretch gap-3 p-3'"
    @click="openThread(thread)"
    @contextmenu="openThreadMenu($event, thread)"
  >
    <img v-if="view === 'cards' && image" :src="image" alt="" loading="lazy" class="h-36 w-full shrink-0 bg-zinc-900 object-cover" />
    <span class="flex min-w-0 flex-1 flex-col gap-1.5" :class="view === 'cards' ? 'w-full p-3' : ''">
      <span v-if="ownTags.length" class="flex flex-wrap gap-1"><ThreadTag v-for="tag in ownTags" :key="tag.id" :tag="tag" /></span>
      <span class="flex items-center gap-1.5">
        <Pin v-if="thread.pinned" class="h-3.5 w-3.5 shrink-0 text-indigo-300" aria-label="Pinned" />
        <span class="min-w-0 break-words text-[15px] font-semibold text-white" :class="view === 'cards' ? 'line-clamp-2' : 'line-clamp-1'">{{ thread.name }}</span>
        <span v-if="unread" class="h-2 w-2 shrink-0 rounded-full bg-white" title="Unread"></span>
        <MentionBadge :count="unreadMentions.countIn(thread.id)" />
      </span>
      <span v-if="text" class="break-words text-[13px] leading-snug text-zinc-400" :class="view === 'cards' ? 'line-clamp-3' : 'line-clamp-1'">{{ text }}</span>
      <span class="mt-auto flex min-w-0 items-center gap-2 pt-0.5 text-xs text-zinc-500">
        <AppAvatar
          :src="author?.avatar_url"
          :fallback="authorName"
          alt=""
          wrapper-class="w-5 h-5 text-[9px] rounded-full bg-indigo-500/20 text-indigo-200 shrink-0 flex items-center justify-center font-bold"
          image-class="w-full h-full object-cover rounded-full"
        />
        <span class="min-w-0 truncate font-medium text-zinc-400">{{ authorName }}</span>
        <span class="flex shrink-0 items-center gap-1" :title="describeCount(thread, true)"><MessageSquareText class="h-3.5 w-3.5" />{{ Math.max(0, thread.message_count - 1) }}<span class="sr-only"> replies</span></span>
        <BellRing v-if="chat.followedThreadIds.has(thread.id)" class="h-3.5 w-3.5 shrink-0 text-indigo-300" aria-label="You follow this post" />
        <Lock v-if="thread.locked" class="h-3.5 w-3.5 shrink-0" aria-label="Locked" />
        <Archive v-if="thread.archived" class="h-3.5 w-3.5 shrink-0" aria-label="Archived" />
        <span class="ml-auto shrink-0">{{ time }}</span>
      </span>
    </span>
    <img v-if="view === 'list' && image" :src="image" alt="" loading="lazy" class="h-20 w-20 shrink-0 self-center rounded-lg bg-zinc-900 object-cover" />
  </button>
</template>
