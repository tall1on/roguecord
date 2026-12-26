<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { Camera, Headphones, MicOff, MonitorUp, Settings } from 'lucide-vue-next'
import AppAvatar from '../../common/AppAvatar.vue'
import { useChatStore, type User } from '../../../stores/chat'
import { useDriveStore } from '../../../stores/drive'
import { useUnreadMentionsStore } from '../../../stores/unreadMentions'
import { useWebRtcStore } from '../../../stores/webrtc'
import { openChannelSettings } from '../../../ui/channelDialogs'
import { openMenu } from '../../../ui/menus'
import { getChannelIcon } from '../../../utils/channelTypes'
import type { ChannelListViewChannel } from '../../../utils/channelListCore'
import { getPresenceStatusColorClass } from '../../../utils/presence'
import MentionBadge from '../../common/MentionBadge.vue'
import { useMemberDrag } from '../../voice/memberDrag'
import VoiceChannelBadge from '../../voice/VoiceChannelBadge.vue'
import ThreadListItem from './ThreadListItem.vue'

// Class, dragging and clicks are for the row, not for the people below it.
defineOptions({ inheritAttrs: false })
const props = defineProps<{ channel: ChannelListViewChannel }>()

const CallDurationLabel = defineAsyncComponent(() => import('../../voice/CallDurationLabel.vue'))
const chatStore = useChatStore()
const webrtcStore = useWebRtcStore()
const driveStore = useDriveStore()
const unreadMentions = useUnreadMentionsStore()

const icon = computed(() => getChannelIcon(props.channel.type))
const canEdit = computed(() => chatStore.hasChannelPermissions && chatStore.canInChannel(props.channel.id, 'manage_channels'))
const pressRow = (event: KeyboardEvent) => (event.currentTarget as HTMLElement).click()
const isCall = computed(() => props.channel.type === 'voice' || props.channel.type === 'drive')
const getVoiceParticipantUser = (participant: User) => {
  return chatStore.users.find((user) => user.id === participant.id) || participant
}

const getUserPresenceStatus = (user: User | null | undefined) => chatStore.getUserPresenceStatus(user)
const isUserScreenSharing = (userId: string) => webrtcStore.userScreenStreams.has(userId)
const isUserCameraSharing = (userId: string) => webrtcStore.userCameraStreams.has(userId)
const memberDrag = useMemberDrag(() => props.channel.id)
const isVoiceUserSpeaking = (userId: string) => webrtcStore.isUserSpeaking(userId)
</script>

<template>
  <div v-bind="memberDrag.dropTarget.value">
    <div v-if="channel.isRendered" v-bind="$attrs" tabindex="0" role="link" :aria-current="channel.isActive ? 'page' : undefined" @keydown.enter.self="pressRow" class="focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-400 relative flex items-center px-2 py-1.5 rounded-lg cursor-pointer group mb-[2px] transition-colors">
      <div v-if="channel.showUnreadIndicator" class="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full bg-white"></div>
      <component :is="icon" class="w-5 h-5 mr-1.5 shrink-0" :class="channel.iconClass" :title="channel.type === 'drive' ? 'Drive Together' : undefined" />
      <span class="truncate font-medium">{{ channel.name }}</span>
      <VoiceChannelBadge v-if="isCall" :channel-id="channel.id" />
      <MentionBadge :count="unreadMentions.countIn(channel.id)" class="ml-auto" />
      <CallDurationLabel v-if="isCall && webrtcStore.getCallStartedAt(channel.id)" :channel-id="channel.id" class="ml-auto pl-2 shrink-0 text-[11px]" />
      <button v-if="canEdit" type="button" class="ml-auto hidden shrink-0 rounded-sm pl-2 text-zinc-500 hover:text-zinc-200 group-hover:block group-focus-within:block touch:hidden! phone:hidden!" title="Edit channel" :aria-label="`Edit channel ${channel.name}`" @click.stop="openChannelSettings({ type: 'channel', id: channel.id })">
        <Settings class="h-3.5 w-3.5" />
      </button>
    </div>

    <ThreadListItem v-for="thread in channel.threads" :key="thread.id" :thread="thread" />

    <div v-if="channel.showVoiceParticipants" class="pl-8 pr-2 pb-2 pt-1 space-y-1">
    <div
      v-for="participant in webrtcStore.channelParticipants.get(channel.id)"
      :key="participant.id"
      class="flex items-center text-zinc-300 text-[13px] hover:text-white cursor-pointer transition-colors px-1 py-0.5 rounded-md hover:bg-zinc-900/50"
      v-bind="memberDrag.source(participant.id)"
      @contextmenu="openMenu($event, 'member', { user: getVoiceParticipantUser(participant), channelId: channel.id })"
    >
      <AppAvatar
        :src="getVoiceParticipantUser(participant).avatar_url"
        :fallback="getVoiceParticipantUser(participant).username"
        wrapper-class="relative w-5 h-5 rounded-full bg-indigo-500/20 text-indigo-400 mr-2 flex items-center justify-center text-[10px] font-bold overflow-visible"
        image-class="w-full h-full object-cover rounded-full"
        :class="isVoiceUserSpeaking(participant.id) ? 'ring-2 ring-green-500 ring-offset-1 ring-offset-zinc-950' : ''"
      >
        <div v-if="channel.type !== 'voice'" class="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border border-zinc-950" :class="getPresenceStatusColorClass(getUserPresenceStatus(getVoiceParticipantUser(participant)))"></div>
      </AppAvatar>
      <span class="truncate flex-1 font-medium">{{ getVoiceParticipantUser(participant).username }}</span>
      <span v-if="channel.type === 'drive' && driveStore.getSpeedLabel(participant.id, channel.id)" class="shrink-0 text-[10px] tabular-nums text-indigo-300" title="Current GPS speed (approximate)">{{ driveStore.getSpeedLabel(participant.id, channel.id) }}</span>
      <div class="flex items-center gap-1 ml-2">
        <MicOff v-if="participant.isServerMuted" class="w-3 h-3 text-amber-400" aria-label="Muted by a moderator" />
        <MicOff v-else-if="participant.isMuted || participant.isDeafened" class="w-3 h-3 text-red-400" />
        <MonitorUp v-if="isUserScreenSharing(participant.id)" class="w-3.5 h-3.5 text-green-400" title="Screen sharing" />
        <Camera v-if="isUserCameraSharing(participant.id)" class="w-3.5 h-3.5 text-green-400" title="Camera sharing" />
        <Headphones v-if="participant.isServerDeafened" class="w-3 h-3 text-amber-400" aria-label="Deafened by a moderator" />
        <div v-else-if="participant.isDeafened" class="relative flex items-center justify-center">
          <Headphones class="w-3 h-3 text-red-400" />
          <div class="absolute w-3.5 h-[1.5px] bg-red-400 rotate-45 rounded-full"></div>
        </div>
      </div>
    </div>
  </div>
  </div>
</template>

<style scoped src="./phoneSidebar.css"></style>
