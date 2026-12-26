<script setup lang="ts">
import { computed } from 'vue'
import { Paperclip } from 'lucide-vue-next'
import type { Message } from '../../stores/chat'
import { formatDateDivider, formatTime, getReplyPreviewText, type ChatViewMessageEntry } from '../../utils/chatViewCore'
import { useMessageTextStore } from '../../stores/messageText'
import { getHour12 } from '../../utils/timeFormat'
import AppAvatar from '../common/AppAvatar.vue'
import AuthorBadge from '../common/AuthorBadge.vue'
import MessageText from './MessageText.vue'

const props = defineProps<{ entry: ChatViewMessageEntry; message?: Message; channelName?: string }>()
const emit = defineEmits<{ open: [] }>()
defineSlots<{ default?(): unknown }>()

const messageText = useMessageTextStore()
const date = computed(() => props.message ? `${formatDateDivider(props.message.created_at)}, ${formatTime(props.message.created_at, getHour12())}` : props.entry.timeLabel)
const files = computed(() => props.entry.attachments.map((attachment) => attachment.displayLabel).join(', '))
/** What can be clicked in the text stays usable. */
const open = (event: MouseEvent) => { if (!(event.target as Element).closest('a, button, [role="button"], .msg-spoiler')) emit('open') }
</script>

<template>
  <article class="cursor-pointer rounded-lg border border-white/5 bg-zinc-900/50 p-2.5 transition-colors hover:border-white/10 hover:bg-zinc-900" @click="open">
    <div class="flex items-center gap-2">
      <AppAvatar
        :src="entry.authorAvatarUrl"
        :fallback="entry.authorUsername"
        wrapper-class="w-6 h-6 text-[10px] rounded-full bg-indigo-500/20 text-indigo-200 shrink-0 flex items-center justify-center font-bold"
        image-class="w-full h-full object-cover rounded-full"
      />
      <span class="role-color min-w-0 truncate text-[13px] font-semibold" :style="{ color: entry.roleColor || 'var(--color-zinc-200)' }">{{ entry.authorUsername }}</span>
      <AuthorBadge v-if="entry.authorBadge" :badge="entry.authorBadge" />
      <span class="ml-auto shrink-0 text-[10px] font-medium text-zinc-500">{{ date }}</span>
    </div>
    <MessageText v-if="entry.contentHtml !== null" class="message-preview-text mt-1.5 line-clamp-5" :html="entry.contentHtml" />
    <p v-else-if="message?.content" class="message-preview-text mt-1.5 break-all text-[13px] text-zinc-300">{{ getReplyPreviewText(message, messageText.namesIn([message.content])) }}</p>
    <p v-if="entry.embedPreview" class="mt-1.5 line-clamp-4 break-words border-l-2 border-zinc-700 pl-2 text-[13px] text-zinc-400">{{ entry.embedPreview }}</p>
    <p v-if="files" class="mt-1.5 flex items-center gap-1.5 text-xs text-zinc-400">
      <Paperclip class="h-3 w-3 shrink-0" /><span class="truncate">{{ files }}</span>
    </p>
    <div class="mt-1.5 flex items-center gap-1 text-xs">
      <span v-if="channelName" class="min-w-0 truncate text-zinc-500">#{{ channelName }}</span>
      <span class="ml-auto flex shrink-0 gap-1">
        <slot />
        <button type="button" class="rounded-md px-2 py-1 font-medium text-indigo-300 hover:bg-zinc-800 hover:text-white phone:px-3 phone:py-2.5" @click="emit('open')">Jump</button>
      </span>
    </div>
  </article>
</template>
