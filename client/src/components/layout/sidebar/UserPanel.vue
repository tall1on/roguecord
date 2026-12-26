<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { Circle, EyeOff, Headphones, Mic, MicOff, MinusCircle, Moon, Settings } from 'lucide-vue-next'
import AppAvatar from '../../common/AppAvatar.vue'
import { useChatStore, type PresenceStatus } from '../../../stores/chat'
import { useVoiceControlStore } from '../../../stores/voiceControl'
import { inPrivateCall } from '../../../utils/privateCallState'
import { useWebRtcStore } from '../../../stores/webrtc'
import { keepMenuInView } from '../../../utils/menuPosition'
import { getPresenceStatusColorClass, getPresenceStatusLabel } from '../../../utils/presence'

/** The signed-in member at the bottom of the sidebar. */
defineProps<{ phoneLayout: boolean }>()
const emit = defineEmits<{ 'open-admin': [] }>()

const chatStore = useChatStore()
const webrtcStore = useWebRtcStore()
const voiceControl = useVoiceControlStore()
const userStatusMenuVisible = ref(false)
const userStatusMenuX = ref(0)
const userStatusMenuY = ref(0)
const userStatusMenuRef = ref<HTMLElement | null>(null)

const updateUserStatusMenuPosition = () => {
  if (!userStatusMenuVisible.value || !userStatusMenuRef.value) return
  const { x, y } = keepMenuInView(userStatusMenuRef.value, userStatusMenuX.value, userStatusMenuY.value)
  userStatusMenuX.value = x
  userStatusMenuY.value = y
}

const userPanelName = computed(() => chatStore.currentUser?.username || chatStore.localUsername || 'Not connected')
const hasCurrentUser = computed(() => !!chatStore.currentUser)
const userPanelAvatarUrl = computed(() => chatStore.currentUser?.avatar_url || chatStore.getLocalAvatar())
const currentPresenceStatus = computed<PresenceStatus>(() => chatStore.getUserPresenceStatus(chatStore.currentUser))

const PRESENCE_OPTIONS: Array<{ value: PresenceStatus; label: string; icon: typeof Circle }> = [
  { value: 'online', label: 'Online', icon: Circle },
  { value: 'idle', label: 'Idle', icon: Moon },
  { value: 'dnd', label: 'Do Not Disturb', icon: MinusCircle },
  { value: 'invisible', label: 'Invisible', icon: EyeOff }
]

const openUserStatusMenu = (event: MouseEvent) => {
  if (!hasCurrentUser.value) {
    return
  }

  event.preventDefault()
  event.stopPropagation()
  userStatusMenuX.value = event.clientX
  userStatusMenuY.value = event.clientY
  userStatusMenuVisible.value = true

  nextTick(() => {
    const menuElement = userStatusMenuRef.value
    if (!menuElement || typeof window === 'undefined') {
      return
    }

    // Open towards the free side; whatever still sticks out is moved back in.
    const { width, height } = menuElement.getBoundingClientRect()
    const fitted = keepMenuInView(menuElement, event.clientX, event.clientY)
    if (fitted.x < event.clientX) userStatusMenuX.value = event.clientX - width
    if (fitted.y < event.clientY) userStatusMenuY.value = event.clientY - height
    updateUserStatusMenuPosition()
  })
}

const closeUserStatusMenu = () => {
  userStatusMenuVisible.value = false
}

const selectPresenceStatus = (status: PresenceStatus) => {
  chatStore.setPresenceStatus(status)
  closeUserStatusMenu()
}

const isVoiceUserSpeaking = (userId: string) => webrtcStore.isUserSpeaking(userId)

const closeFromOutside = (event: MouseEvent) => {
  if (userStatusMenuVisible.value && !userStatusMenuRef.value?.contains(event.target as Node)) closeUserStatusMenu()
}

onMounted(() => {
  document.addEventListener('click', closeFromOutside)
  window.addEventListener('resize', updateUserStatusMenuPosition)
})

onUnmounted(() => {
  document.removeEventListener('click', closeFromOutside)
  window.removeEventListener('resize', updateUserStatusMenuPosition)
})
</script>

<template>
  <div class="shrink-0">
    <div class="user-panel h-[52px] bg-zinc-900 border-t border-white/5 px-2 flex items-center shrink-0">
      <div class="flex items-center hover:bg-zinc-800/80 p-1.5 rounded-lg cursor-pointer flex-1 min-w-0 transition-colors" @click="phoneLayout && openUserStatusMenu($event)" @contextmenu="openUserStatusMenu">
        <AppAvatar
          :src="userPanelAvatarUrl"
          :fallback="userPanelName"
          wrapper-class="w-8 h-8 rounded-full bg-indigo-500/20 text-indigo-400 relative shrink-0 flex items-center justify-center font-bold text-sm overflow-visible"
          image-class="w-full h-full object-cover rounded-full"
          :class="chatStore.currentUser && isVoiceUserSpeaking(chatStore.currentUser.id) ? 'ring-2 ring-green-500 ring-offset-1 ring-offset-zinc-900' : ''"
        />
        <div class="ml-2.5 flex-1 min-w-0">
          <div class="text-[13px] font-bold text-white truncate drop-shadow-xs">{{ userPanelName }}</div>
          <div class="text-[11px] font-medium text-zinc-400 flex items-center gap-1.5 truncate mt-0.5">
            <span class="w-1.5 h-1.5 rounded-full" :class="getPresenceStatusColorClass(currentPresenceStatus)"></span>
            {{ hasCurrentUser ? getPresenceStatusLabel(currentPresenceStatus) : 'Offline' }}
          </div>
        </div>
      </div>
      <div class="flex items-center gap-0.5 ml-1 shrink-0">
        <button class="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white transition-colors" title="Settings" @click="emit('open-admin')">
          <Settings class="w-4 h-4" />
        </button>
        <button class="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed" :disabled="!webrtcStore.activeVoiceChannelId && !inPrivateCall" :class="voiceControl.isMicOff ? 'text-red-400' : 'text-zinc-400 hover:text-white'" :title="voiceControl.micLabel" :aria-label="voiceControl.micLabel" @click="webrtcStore.toggleMute()">
          <MicOff v-if="voiceControl.isMicOff" class="w-4 h-4" />
          <Mic v-else class="w-4 h-4" />
        </button>
        <button class="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors relative disabled:opacity-50 disabled:cursor-not-allowed" :disabled="!webrtcStore.activeVoiceChannelId && !inPrivateCall" :class="webrtcStore.isDeafened ? 'text-red-400' : 'text-zinc-400 hover:text-white'" :title="webrtcStore.isDeafened ? 'Undeafen' : 'Deafen'" @click="webrtcStore.toggleDeafen()">
          <Headphones class="w-4 h-4" />
          <div v-if="webrtcStore.isDeafened" class="absolute w-5 h-[1.5px] bg-red-400 rotate-45 rounded-full"></div>
        </button>
      </div>
    </div>

    <div v-if="userStatusMenuVisible && hasCurrentUser" ref="userStatusMenuRef" class="user-status-context-menu fixed z-50 w-56 rounded-xl border border-white/10 bg-zinc-950 shadow-2xl py-1 backdrop-blur-md" :style="{ left: `${userStatusMenuX}px`, top: `${userStatusMenuY}px` }">
      <button
        v-for="option in PRESENCE_OPTIONS"
        :key="option.value"
        class="w-full px-3 py-2 text-left text-sm flex items-center justify-between gap-2 font-medium transition-colors hover:bg-zinc-900/80"
        :class="currentPresenceStatus === option.value ? 'text-white' : 'text-zinc-300'"
        @click="selectPresenceStatus(option.value)"
      >
        <span class="flex items-center gap-2">
          <component :is="option.icon" class="w-4 h-4" />
          {{ option.label }}
        </span>
        <span class="w-2.5 h-2.5 rounded-full" :class="getPresenceStatusColorClass(option.value)"></span>
      </button>
    </div>
  </div>
</template>

<style scoped src="./phoneSidebar.css"></style>
