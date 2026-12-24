import { defineAsyncComponent } from 'vue'
import { useChatStore } from '../stores/chat'
import { useWebRtcStore } from '../stores/webrtc'
import { addMenuSection } from '../ui/menus'

const LocalVolumeMenuItem = defineAsyncComponent(() => import('../components/voice/LocalVolumeMenuItem.vue'))

export const startVoice = () => {
  const chat = useChatStore()
  const webrtc = useWebRtcStore()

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
}
