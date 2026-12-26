<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { MoreHorizontal, Pin, Reply } from 'lucide-vue-next'
import { useChatStore, type Message } from '../../stores/chat'
import { useServerTagsStore } from '../../stores/serverTags'
import { openedMenu, openMenu } from '../../ui/menus'
import { jumpToMessage } from '../../ui/messageNavigation'
import { editedMessageId, messageSelection, toggleMessageSelection } from '../../ui/messageTools'
import { getMessageBlocks } from '../../ui/messageBlocks'
import { formatDateDivider, formatTime, getMessageDayKey, type ChatViewMessageEntry } from '../../utils/chatViewCore'
import { canDeleteMessage } from '../../utils/messageRights'
import { getHour12 } from '../../utils/timeFormat'
import AppAvatar from '../common/AppAvatar.vue'
import MessageAttachments from './MessageAttachments.vue'
import MessageEmbeds from './MessageEmbeds.vue'
import MessageText from './MessageText.vue'
import AuthorBadge from '../common/AuthorBadge.vue'
import ServerTag from '../common/ServerTag.vue'

const props = defineProps<{
  entry: ChatViewMessageEntry
  /** Missing for a moment when the message was just deleted. */
  message?: Message
  highlighted?: boolean
}>()

const MessageReactionChip = defineAsyncComponent(() => import('./MessageReactionChip.vue'))
const MessageEditor = defineAsyncComponent(() => import('./MessageEditor.vue'))
const RichEmbeds = defineAsyncComponent(() => import('./RichEmbeds.vue'))
const chatStore = useChatStore()
const serverTags = useServerTagsStore()
const serverTag = computed(() => serverTags.get(props.message?.user_id))

const editing = computed(() => !!props.message && editedMessageId.value === props.message.id)
const editedLabel = computed(() => {
  const { message } = props
  if (!message?.edited_at) return ''
  const sameDay = getMessageDayKey(message.edited_at) === getMessageDayKey(message.created_at)
  return `(edited ${sameDay ? '' : `${formatDateDivider(message.edited_at)}, `}${formatTime(message.edited_at, getHour12())})`
})
const blocks = computed(() => props.message ? getMessageBlocks(props.message) : [])
const hasText = computed(() => props.entry.contentHtml !== null && !blocks.value.some((block) => block.replacesText?.(props.message!)))
const originalId = computed(() => props.message?.reply_to_message?.id ?? null)

const selection = computed(() => props.message && messageSelection.value?.channelId === props.message.channel_id ? messageSelection.value.ids : null)
const selected = computed(() => selection.value?.has(props.entry.messageId) === true)
const selectable = computed(() => !!props.message && !!selection.value && canDeleteMessage(props.message))
const toggleSelected = (event: MouseEvent) => {
  if (!selectable.value) return
  // The checkbox changes by itself.
  if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
  event.stopPropagation()
  toggleMessageSelection(props.message!, event.shiftKey)
}

const openMessageMenu = (event: MouseEvent) => {
  if (props.message && !selection.value) openMenu(event, 'message', { message: props.message })
}

const menuButton = ref<HTMLButtonElement | null>(null)
const openedByKeyboard = ref(false)
const openMenuFromButton = (event: MouseEvent) => {
  const { left, bottom } = menuButton.value!.getBoundingClientRect()
  openMessageMenu(new MouseEvent('contextmenu', { clientX: left, clientY: bottom }))
  // Without a pointer, the focus goes along and comes back.
  openedByKeyboard.value = event.detail === 0 && openedMenu.value !== null
  if (openedByKeyboard.value) void nextTick(() => document.querySelector<HTMLElement>('[role="menu"] button')?.focus())
}
watch(openedMenu, (menu) => {
  if (menu || !openedByKeyboard.value) return
  openedByKeyboard.value = false
  void nextTick(() => { if (document.activeElement === document.body) menuButton.value?.focus() })
})
</script>

<template>
  <div
    :data-message-id="entry.messageId"
    class="message-row relative flex items-start gap-3 py-1 px-2 -mx-2 rounded-lg transition-colors group long-press-menu"
    :class="[
      highlighted ? 'bg-indigo-500/20 duration-0' : selected ? 'bg-red-500/10' : entry.mentionsMe ? 'bg-amber-400/10 hover:bg-amber-400/15 duration-700 hover:duration-100' : 'hover:bg-zinc-900/40 duration-700 hover:duration-100',
      entry.mentionsMe ? 'shadow-[inset_2px_0_0_0_var(--color-amber-400)]' : '',
      selection ? (selectable ? 'cursor-pointer select-none' : 'opacity-50 select-none') : ''
    ]"
    @contextmenu="openMessageMenu"
    @click.capture="selection && toggleSelected($event)"
  >
    <input
      v-if="selection"
      type="checkbox"
      class="mt-3 h-4 w-4 shrink-0 accent-red-500"
      :checked="selected"
      :disabled="!selectable"
      :aria-label="`Select message from ${entry.authorUsername}`"
    />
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
        <AuthorBadge v-if="entry.authorBadge" :badge="entry.authorBadge" />
        <ServerTag v-if="serverTag" :tag="serverTag" />
        <span class="message-time shrink-0 text-[10px] font-medium text-zinc-500 group-hover:text-zinc-400">{{ entry.timeLabel }}</span>
        <span v-if="editedLabel" class="shrink-0 text-[10px] text-zinc-500">{{ editedLabel }}</span>
        <Pin v-if="message?.pinned_at" class="h-3 w-3 shrink-0 self-center text-zinc-500" role="img" aria-label="Pinned" />
      </div>
      <p v-if="entry.command" class="mb-1 truncate text-xs text-zinc-400"><span class="font-medium text-zinc-300">{{ entry.command.userName }}</span> used <span class="font-medium text-indigo-300">/{{ entry.command.name }}</span></p>
      <button
        v-if="entry.reply"
        type="button"
        class="mb-1 flex max-w-full items-center gap-2 rounded-md border border-white/5 bg-zinc-900/50 px-2.5 py-1.5 text-left transition-colors enabled:hover:border-white/10 enabled:hover:bg-zinc-900 sm:max-w-[min(100%,420px)]"
        :disabled="!originalId"
        :aria-label="`Go to the message from ${entry.reply.authorName}: ${entry.reply.previewText}`"
        @click="originalId && jumpToMessage(entry.channelId, originalId)"
      >
        <Reply class="w-3.5 h-3.5 shrink-0 text-zinc-500" />
        <span class="min-w-0">
          <span class="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400"><span class="truncate">{{ entry.reply.authorName }}</span><AuthorBadge v-if="entry.reply.authorBadge" :badge="entry.reply.authorBadge" /></span>
          <span class="block text-[12px] text-zinc-500 truncate">{{ entry.reply.previewText }}</span>
        </span>
      </button>
      <MessageEditor v-if="editing" :message="message!" />
      <MessageText v-else-if="hasText" class="message-text" :html="entry.contentHtml!" />
      <MessageAttachments v-if="entry.attachments.length" :attachments="entry.attachments" />
      <MessageEmbeds v-if="entry.embeds.length" :embeds="entry.embeds" />
      <RichEmbeds v-if="entry.richEmbeds.length" :embeds="entry.richEmbeds" />
      <component :is="block.component" v-for="block in blocks" :key="block.id" :message="message!" />
      <div v-if="entry.reactions.length > 0" class="mt-2 flex flex-wrap gap-2">
        <MessageReactionChip
          v-for="reaction in entry.reactions"
          :key="`${entry.messageId}-${reaction.emoji}`"
          :reaction="reaction"
          @toggle="chatStore.toggleMessageReaction(entry.channelId, entry.messageId, $event)"
        />
      </div>
    </div>
    <button
      v-if="message && !selection"
      ref="menuButton"
      type="button"
      class="absolute right-2 top-1 grid h-7 w-7 place-items-center rounded-md border border-white/10 bg-zinc-900 text-zinc-400 opacity-0 shadow-xs transition-opacity hover:text-white focus-visible:opacity-100 group-hover:opacity-100 touch:hidden"
      :aria-label="`Actions for the message from ${entry.authorUsername}`"
      aria-haspopup="menu"
      @click="openMenuFromButton"
    >
      <MoreHorizontal class="h-4 w-4" />
    </button>
  </div>
</template>
