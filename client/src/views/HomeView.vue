<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { Users } from 'lucide-vue-next'
import { useChatStore } from '../stores/chat'
import RougeCordMark from '../components/branding/RougeCordMark.vue'
import ChannelTopic from '../components/chat/ChannelTopic.vue'
import ChannelHeaderActions from '../components/chat/ChannelHeaderActions.vue'
import MessageComposer from '../components/chat/MessageComposer.vue'
import MessageList from '../components/chat/MessageList.vue'
import CommandArea from '../components/chat/CommandArea.vue'
import TypingIndicator from '../components/chat/TypingIndicator.vue'
import PhoneBackButton from '../components/layout/PhoneBackButton.vue'
import { usePhonePane } from '../composables/usePhonePane'
import { hasMessages } from '../utils/channelRules'
import { editLastMessage, messagePanel, messageSelection } from '../ui/messageTools'

const ForumView = defineAsyncComponent(() => import('../components/forum/ForumView.vue'))
const ThreadNotice = defineAsyncComponent(() => import('../components/threads/ThreadNotice.vue'))
const ThreadTitle = defineAsyncComponent(() => import('../components/threads/ThreadTitle.vue'))
const FolderView = defineAsyncComponent(() => import('../components/chat/FolderView.vue'))
const MessagePanel = defineAsyncComponent(() => import('../components/chat/MessagePanel.vue'))
const MessageSelectionBar = defineAsyncComponent(() => import('../components/chat/MessageSelectionBar.vue'))
const DriveTogetherPanel = defineAsyncComponent(() => import('../components/voice/DriveTogetherPanel.vue'))
const VoiceChannelPanel = defineAsyncComponent(() => import('../components/voice/VoiceChannelPanel.vue'))

defineEmits<{ 'open-members': [] }>()

const { isPhone, closeContent } = usePhonePane()
const chatStore = useChatStore()
const activeTextChannel = computed(() => {
  if (chatStore.activeMainPanel.type !== 'text' || !chatStore.activeMainPanel.channelId) return null
  const channels = chatStore.channels || []
  return channels.find(c => c.id === chatStore.activeMainPanel.channelId && hasMessages(c.type))
})

const activeForum = computed(() => chatStore.activeMainPanel.type === 'forum'
  ? chatStore.channels.find(({ id, type }) => id === chatStore.activeMainPanel.channelId && type === 'forum')
  : undefined)

const activeVoiceChannel = computed(() => {
  if (chatStore.activeMainPanel.type !== 'voice' || !chatStore.activeMainPanel.channelId) return null
  const channels = chatStore.channels || []
  return channels.find(c => c.id === chatStore.activeMainPanel.channelId && (c.type === 'voice' || c.type === 'drive'))
})

const activeFolderChannel = computed(() => {
  if (chatStore.activeMainPanel.type !== 'folder' || !chatStore.activeMainPanel.channelId) return null
  const channels = chatStore.channels || []
  return channels.find(c => c.id === chatStore.activeMainPanel.channelId && c.type === 'folder') || null
})

/** Arrow up in the empty input edits the last own message. */
const onComposerArrowUp = (event: KeyboardEvent) => {
  const { target } = event
  if (event.defaultPrevented || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
  if ((target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type === 'text')) && !target.value && editLastMessage()) event.preventDefault()
}
</script>

<template>
  <div class="flex-1 flex flex-col h-full bg-zinc-950">
    <template v-if="activeTextChannel">
      <!-- Chat Header -->
      <header class="h-12 phone:h-14 border-b border-white/5 flex items-center px-4 shadow-xs shrink-0 bg-zinc-950/80 backdrop-blur-md relative z-10">
        <PhoneBackButton />
        <div class="flex min-w-0 flex-1 items-center gap-3 phone:flex-col phone:items-start phone:gap-0">
          <ThreadTitle v-if="activeTextChannel.type === 'thread'" :channel="activeTextChannel" />
          <h2 v-else class="font-bold text-white flex items-center text-[15px] min-w-0 max-w-full">
            <span class="text-zinc-500 text-lg mr-1.5 font-medium">#</span>
            <span class="truncate">{{ activeTextChannel.name }}</span>
          </h2>
          <ChannelTopic :channel="activeTextChannel" />
        </div>
        <ChannelHeaderActions :channel-id="activeTextChannel.id" />
        <button type="button" class="-mr-2 grid h-11 w-11 shrink-0 place-items-center rounded-xl text-zinc-400 hover:text-white lg:hidden" title="Members" aria-label="Show members" @click="$emit('open-members')"><Users class="w-5 h-5" /></button>
      </header>

      <div class="relative flex min-h-0 flex-1">
        <div class="flex min-w-0 flex-1 flex-col">
          <ThreadNotice v-if="activeTextChannel.type === 'thread'" :channel="activeTextChannel" />
          <MessageList :channel="activeTextChannel" />
          <TypingIndicator :channel-id="activeTextChannel.id" />
          <CommandArea :channel-id="activeTextChannel.id" />
          <MessageSelectionBar v-if="messageSelection" :channel-id="activeTextChannel.id" />
          <MessageComposer v-else :channel="activeTextChannel" data-message-composer @keydown.up="onComposerArrowUp" />
        </div>
        <MessagePanel v-if="messagePanel" :channel="activeTextChannel" />
      </div>
    </template>

    <ForumView v-else-if="activeForum" :channel="activeForum" @open-members="$emit('open-members')" />

    <FolderView v-else-if="activeFolderChannel" :channel="activeFolderChannel" @open-members="$emit('open-members')" />

    <DriveTogetherPanel
      v-else-if="activeVoiceChannel?.type === 'drive'"
      :key="activeVoiceChannel.id"
      :channel-id="activeVoiceChannel.id"
      :channel-name="activeVoiceChannel.name"
      @back="closeContent"
    />
    <VoiceChannelPanel
      v-else-if="activeVoiceChannel"
      :key="activeVoiceChannel.id"
      :channel-id="activeVoiceChannel.id"
      :channel-name="activeVoiceChannel.name"
    />

    <template v-else>
      <header v-if="isPhone" class="flex h-14 shrink-0 items-center border-b border-white/5 px-4"><PhoneBackButton /></header>
      <div class="flex-1 flex items-center justify-center flex-col px-4 text-zinc-500 bg-radial-[ellipse_at_center] from-zinc-900/30 via-zinc-950 to-zinc-950">
        <div class="w-32 h-32 mb-8 flex items-center justify-center opacity-40 mix-blend-plus-lighter">
          <RougeCordMark :size="128" />
        </div>
        <h2 class="text-2xl font-bold text-white mb-3 tracking-tight">No Channel Selected</h2>
        <p class="text-[15px] max-w-md text-center">Select a channel from the sidebar to start chatting in RougeCord.</p>
      </div>
    </template>
  </div>
</template>
