import { Clock, Ear, EarOff, Headphones, MicOff, PhoneOff, SlidersHorizontal } from 'lucide-vue-next'
import { defineAsyncComponent } from 'vue'
import { useChatStore } from '../stores/chat'
import { useVoiceControlStore } from '../stores/voiceControl'
import { useWebRtcStore } from '../stores/webrtc'
import { useWhisperStore } from '../stores/whisper'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { openCreateTemporaryChannel, openVoiceChannelSettings } from '../ui/voiceDialogs'
import { isCallChannel, supportsVoiceSettings } from '../utils/voiceChannels'

const LocalVolumeMenuItem = defineAsyncComponent(() => import('../components/voice/LocalVolumeMenuItem.vue'))
const MoveMemberMenuItem = defineAsyncComponent(() => import('../components/voice/MoveMemberMenuItem.vue'))

export const startVoice = () => {
  const chat = useChatStore()
  const webrtc = useWebRtcStore()
  const control = useVoiceControlStore()
  const whisper = useWhisperStore()

  addMenuSection('member', {
    id: 'local-voice',
    title: 'Local voice settings',
    order: 100,
    items: ({ user, channelId }) => {
      if (!channelId || channelId !== webrtc.activeVoiceChannelId || user.id === chat.currentUser?.id) return []
      const muted = webrtc.isVoiceParticipantMuted(user.id)
      return [
        { id: 'volume', label: 'User volume', component: LocalVolumeMenuItem },
        {
          id: 'mute',
          label: muted ? 'Unmute locally' : 'Mute locally',
          hint: muted ? 'On' : 'Off',
          danger: muted,
          keepOpen: true,
          run: () => webrtc.setVoiceParticipantMuted(user.id, !muted)
        }
      ]
    }
  })

  addMenuSection('member', {
    id: 'whisper',
    order: 150,
    items: ({ user, channelId }) => {
      if (!whisper.isSupported || user.id === chat.currentUser?.id) return []
      const isTarget = whisper.targets.userIds.includes(user.id)
      const isBlocked = whisper.blockedIds.includes(user.id)
      return [
        ...(isTarget || (channelId && whisper.canWhisper) ? [{
          id: 'target', label: 'Hears my whisper', icon: Ear, hint: isTarget ? 'On' : 'Off', keepOpen: true,
          run: () => whisper.toggleTarget('userIds', user.id)
        }] : []),
        ...(isBlocked || channelId ? [{
          id: 'block', label: 'Block their whispers', icon: EarOff, hint: isBlocked ? 'On' : 'Off', keepOpen: true,
          run: () => whisper.setBlocked(user.id, !isBlocked)
        }] : [])
      ]
    }
  })

  addMenuSection('member', {
    id: 'voice-moderation',
    title: 'For everybody',
    order: 200,
    items: ({ user, channelId }) => {
      if (!channelId) return []
      const participant = webrtc.channelParticipants.get(channelId)?.find(({ id }) => id === user.id)
      const { isServerMuted = false, isServerDeafened = false } = participant ?? {}
      const items: MenuItem[] = []
      if (control.canActOn(channelId, user.id, 'mute_members')) items.push({
        id: 'mute', label: 'Server mute', icon: MicOff, hint: isServerMuted ? 'On' : 'Off', danger: isServerMuted, keepOpen: true,
        run: () => control.restrictMember(channelId, user.id, 'mute', !isServerMuted)
      })
      if (control.canActOn(channelId, user.id, 'deafen_members')) items.push({
        id: 'deafen', label: 'Server deafen', icon: Headphones, hint: isServerDeafened ? 'On' : 'Off', danger: isServerDeafened, keepOpen: true,
        run: () => control.restrictMember(channelId, user.id, 'deafen', !isServerDeafened)
      })
      if (control.canActOn(channelId, user.id, 'move_members')) {
        if (control.moveTargets(channelId).length) items.push({ id: 'move', label: 'Move to', component: MoveMemberMenuItem })
        items.push({ id: 'disconnect', label: 'Disconnect', icon: PhoneOff, danger: true, run: () => control.disconnectMember(channelId, user.id) })
      }
      return items
    }
  })

  addMenuSection('channel', {
    id: 'voice',
    order: 200,
    items: ({ channel: { id } }) => {
      // The channel list passes less than the whole channel.
      const channel = chat.channels.find((entry) => entry.id === id)
      if (!channel || !isCallChannel(channel) || channel.user_limit === undefined) return []
      const isTarget = whisper.targets.channelIds.includes(channel.id)
      return [
        ...(chat.canInChannel(channel.id, 'manage_channels')
          ? [{ id: 'settings', label: 'Voice settings', icon: SlidersHorizontal, run: () => openVoiceChannelSettings(channel) }] : []),
        ...(isTarget || (whisper.canWhisper && chat.canInChannel(channel.id, 'whisper')) ? [{
          id: 'whisper', label: 'Hears my whisper', icon: Ear, hint: isTarget ? 'On' : 'Off', keepOpen: true,
          run: () => whisper.toggleTarget('channelIds', channel.id)
        }] : [])
      ]
    }
  })

  const temporaryItems = (categoryId: string | null): MenuItem[] =>
    supportsVoiceSettings(chat.channels) && chat.canInCategory(categoryId, 'create_temporary_channels')
      ? [{ id: 'create-temporary', label: 'Create temporary channel', icon: Clock, run: () => openCreateTemporaryChannel(categoryId) }]
      : []
  addMenuSection('channel', { id: 'temporary', order: 510, items: ({ channel }) => temporaryItems(channel.category_id ?? null) })
  addMenuSection('category', { id: 'temporary', order: 510, items: ({ categoryId }) => temporaryItems(categoryId) })
  addMenuSection('channelList', { id: 'temporary', order: 510, items: () => temporaryItems(null) })
}
