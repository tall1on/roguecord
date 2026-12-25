<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import { Reply } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { openMenu } from '../../ui/menus'
import type { ChatViewMessageEntry } from '../../utils/chatViewCore'
import AppAvatar from '../common/AppAvatar.vue'
import MessageAttachments from './MessageAttachments.vue'
import MessageEmbeds from './MessageEmbeds.vue'

const props = defineProps<{ entry: ChatViewMessageEntry }>()

const MessageReactionChip = defineAsyncComponent(() => import('./MessageReactionChip.vue'))
const chatStore = useChatStore()

const openMessageMenu = (event: MouseEvent) => {
  const message = chatStore.activeChannelMessages.find((entry) => entry.id === props.entry.messageId)
  if (message) openMenu(event, 'message', { message })
}
</script>

<template>
  <div
    class="message-row flex items-start gap-3 hover:bg-zinc-900/40 py-1 px-2 -mx-2 rounded-lg transition-colors duration-100 group long-press-menu"
    @contextmenu="openMessageMenu"
  >
    <AppAvatar
      :src="entry.authorAvatarUrl"
      :fallback="entry.authorUsername"
      wrapper-class="message-avatar w-10 h-10 rounded-full bg-indigo-500/20 text-indigo-200 shrink-0 flex items-center justify-center font-bold mt-0.5 overflow-visible"
      image-class="w-full h-full object-cover rounded-full"
    />
    <div class="flex-1 min-w-0">
      <div class="message-head flex items-baseline gap-2 mb-[1px]">
        <span
          class="message-author role-color min-w-0 truncate font-semibold text-[14px] cursor-pointer transition-colors hover:brightness-110"
          :style="{ color: entry.roleColor || 'var(--color-zinc-200)' }"
        >{{ entry.authorUsername }}</span>
        <span class="message-time shrink-0 text-[10px] font-medium text-zinc-500 group-hover:text-zinc-400">{{ entry.timeLabel }}</span>
      </div>
      <div v-if="entry.reply" class="mb-1 flex max-w-[420px] items-center gap-2 rounded-md border border-white/5 bg-zinc-900/50 px-2.5 py-1.5">
        <Reply class="w-3.5 h-3.5 shrink-0 text-zinc-500" />
        <div class="min-w-0">
          <p class="text-[11px] font-medium text-zinc-400 truncate">{{ entry.reply.authorName }}</p>
          <p class="text-[12px] text-zinc-500 truncate">{{ entry.reply.previewText }}</p>
        </div>
      </div>
      <p
        v-if="entry.contentHtml !== null"
        class="message-text text-zinc-300 whitespace-pre-wrap break-words leading-[1.35] text-[14px]"
        v-html="entry.contentHtml"
      ></p>
      <MessageAttachments v-if="entry.attachments.length" :attachments="entry.attachments" />
      <MessageEmbeds v-if="entry.embeds.length" :embeds="entry.embeds" />
      <div v-if="entry.reactions.length > 0" class="mt-2 flex flex-wrap gap-2">
        <MessageReactionChip
          v-for="reaction in entry.reactions"
          :key="`${entry.messageId}-${reaction.emoji}`"
          :reaction="reaction"
          @toggle="chatStore.toggleMessageReaction(entry.channelId, entry.messageId, $event)"
        />
      </div>
    </div>
  </div>
</template>
