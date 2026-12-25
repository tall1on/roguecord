<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { RouterView, useRouter } from 'vue-router'
import { ArrowLeft, Minus, Square, X, AlertCircle } from 'lucide-vue-next'
import { useChatStore } from '../stores/chat'
import { useWebRtcStore } from '../stores/webrtc'
import { useTrackRecordingUploadsStore } from '../stores/trackRecordingUploads'
import { useDriveStore } from '../stores/drive'
import LoginModal from '../components/layout/modals/LoginModal.vue'
import CreateServerModal from '../components/layout/modals/CreateServerModal.vue'
import ServerListSidebar from '../components/layout/ServerListSidebar.vue'
import ChannelListSidebar from '../components/layout/ChannelListSidebar.vue'
import MemberListSidebar from '../components/layout/MemberListSidebar.vue'
import ModerationBar from '../components/moderation/ModerationBar.vue'
import { canOpenServerSettings as mayOpenServerSettings } from '../components/settings/serverSections'
import AppContextMenu from '../components/ui/AppContextMenu.vue'
import AppDialogs from '../components/ui/AppDialogs.vue'
import { startFeatures } from '../features'
import { openServerSettings, openUserSettings, serverSettingsSection, userSettingsSection } from '../ui/settings'
import { isTauri } from '../utils/isTauri'
import { setDesktopBusy } from '../utils/desktop'
import { isCachyOS } from '../utils/isCachyOS'
import { autoConnectLastServer } from '../utils/preferences'
import { useTouchPhone } from '../composables/usePhoneLayout'
import { usePhonePane } from '../composables/usePhonePane'

const InviteModal = defineAsyncComponent(() => import('../components/layout/modals/InviteModal.vue'))
const ServerSettingsModal = defineAsyncComponent(() => import('../components/layout/modals/ServerSettingsModal.vue'))
const UserSettingsModal = defineAsyncComponent(() => import('../components/layout/modals/UserSettingsModal.vue'))
const DriveTogetherPanel = defineAsyncComponent(() => import('../components/voice/DriveTogetherPanel.vue'))
const RolePreviewBanner = defineAsyncComponent(() => import('../components/layout/RolePreviewBanner.vue'))
const CameraOrientationDialog = defineAsyncComponent(() => import('../components/voice/CameraOrientationDialog.vue'))

startFeatures()
const chatStore = useChatStore()
const webrtcStore = useWebRtcStore()

watch(() => !!webrtcStore.activeVoiceChannelId || !!chatStore.pendingMessageUploadProgress?.length, busy => {
  void setDesktopBusy(busy)
}, { immediate: true })

const trackRecordingUploads = useTrackRecordingUploadsStore()
useDriveStore()
const router = useRouter()
const inMessages = computed(() => router.currentRoute.value.name === 'messages')
const { isPhone, contentOpen, openContent, closeContent } = usePhonePane()
const isTouchPhone = useTouchPhone()
const phoneBackButton = ref<HTMLButtonElement | null>(null)

// Phones get Drive Together as an overlay of its own instead of the panel inside the home view.
const phoneDriveChannel = computed(() => isTouchPhone.value && chatStore.activeMainPanel.type === 'voice'
  ? chatStore.activeServerChannels.find((channel) => channel.id === chatStore.activeMainPanel.channelId && channel.type === 'drive')
  : undefined)

const phoneDriveOpen = computed(() => Boolean(phoneDriveChannel.value) && contentOpen.value && !inMessages.value)

watch(phoneDriveOpen, (open) => {
  if (open) void nextTick(() => phoneBackButton.value?.focus({ preventScroll: true }))
})

const reopenVoiceChannel = (channelId: string) => {
  chatStore.setActiveVoicePanel(channelId)
  openContent()
}

const showMembers = ref(false)
watch([contentOpen, inMessages, () => chatStore.activeConnectionId, () => chatStore.activeMainPanel.channelId], () => { showMembers.value = false })

watch(isPhone, (phone) => {
  // Shrinking the window or turning the device keeps the open channel in view.
  if (phone && !inMessages.value && chatStore.activeMainPanel.channelId) openContent({ replace: true })
})

watch(() => chatStore.activeConnectionId, (id) => { if (!id && !inMessages.value) closeContent() })

// A channel behind the lists is not being read either.
watch(() => inMessages.value || !contentOpen.value, hidden => chatStore.setInboxOpen(hidden), { immediate: true })

const isTauriApp = isTauri()
const cachyOSBuild = isCachyOS()
const tauriWindow = shallowRef<Awaited<ReturnType<typeof import('@tauri-apps/api/window')['getCurrentWindow']>> | null>(null)
let unlistenWindowResized: null | (() => void) = null
const usernameInput = ref('')
const showCreateServerModal = ref(false)
const newServerAddress = ref('')
const isMaximized = ref(false)
const showInviteModal = ref(false)

const canManageChannels = computed(() => chatStore.currentUserHasPermission('manage_channels'))
const canOpenServerSettings = computed(() => mayOpenServerSettings(chatStore))
const shouldShowMemberList = computed(() => chatStore.activeMainPanel.type !== 'voice')

const activeServer = computed(() => {
  const connection = chatStore.savedConnections.find((c) => c.id === chatStore.activeConnectionId)
  return { name: chatStore.server?.title || connection?.name || 'RougeCord', address: connection?.address ?? '' }
})

// Connected, but the server did not let this app in.
const signInError = computed(() => !inMessages.value && chatStore.isConnected && !chatStore.currentUser && !chatStore.isAuthPending && !chatStore.joinRequest
  ? chatStore.lastError : null)

const login = () => {
  if (usernameInput.value.trim()) {
    chatStore.saveLocalUsername(usernameInput.value.trim())
  }
}

const handleCreateServer = async () => {
  const added = await chatStore.addServerConnection(newServerAddress.value.trim())
  if (added) {
    showCreateServerModal.value = false
    newServerAddress.value = ''
  }
}

const handleRemoveServer = () => {
  if (chatStore.activeConnectionId && confirm('Are you sure you want to remove this server?')) {
    chatStore.removeSavedConnection(chatStore.activeConnectionId)
  }
}

const syncWindowState = async () => {
  if (!tauriWindow.value) {
    return
  }

  isMaximized.value = await tauriWindow.value.isMaximized()
}

const minimizeWindow = async () => {
  if (!tauriWindow.value) {
    return
  }

  await tauriWindow.value.minimize()
}

const toggleMaximizeWindow = async () => {
  if (!tauriWindow.value) {
    return
  }

  await tauriWindow.value.toggleMaximize()
  await syncWindowState()
}

const closeWindow = async () => {
  if (!tauriWindow.value) {
    return
  }

  await tauriWindow.value.close()
}

const handleGlobalKeyDown = (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return
  userSettingsSection.value = null
  showMembers.value = false
}

watch(
  () => chatStore.moderationNotice,
  (notice) => {
    if (!notice) return
    router.replace({ name: 'home' })
  }
)

onMounted(() => {
  document.addEventListener('keydown', handleGlobalKeyDown)
  chatStore.clearError()
  void webrtcStore.initAudioSystem()
  // Resume any track recordings that were captured but not yet uploaded (e.g. after a reload).
  trackRecordingUploads.init()

  const lastUsedServer = localStorage.getItem('lastUsedServer')
  if (lastUsedServer && autoConnectLastServer.value) {
    chatStore.connect(lastUsedServer, true)
  }

  if (!isTauriApp) {
    return
  }

  void (async () => {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    tauriWindow.value = getCurrentWindow()

    await syncWindowState()

    unlistenWindowResized = await tauriWindow.value.onResized(async () => {
      await syncWindowState()
    })
  })()
})

onUnmounted(() => {
  document.removeEventListener('keydown', handleGlobalKeyDown)
  unlistenWindowResized?.()
  unlistenWindowResized = null
})
</script>

<template>
  <div class="app-shell flex w-full flex-col overflow-hidden bg-zinc-950 text-zinc-300 font-sans" :class="{ 'phone-layout': isPhone }">
    <div
      v-if="isTauriApp && !cachyOSBuild && !isTouchPhone"
      class="tauri-titlebar flex h-10 shrink-0 items-center border-b border-zinc-800 bg-zinc-900/95"
    >
      <div class="tauri-titlebar-drag-region flex min-w-0 flex-1 items-center px-4" data-tauri-drag-region>
        <div class="truncate text-sm font-medium text-zinc-400">
          {{ activeServer.name }}
        </div>
      </div>

      <div class="tauri-titlebar-controls flex h-full items-stretch">
        <button
          type="button"
          class="tauri-titlebar-button"
          aria-label="Minimize window"
          @click="minimizeWindow"
        >
          <Minus class="h-4 w-4" />
        </button>
        <button
          type="button"
          class="tauri-titlebar-button"
          :aria-label="isMaximized ? 'Restore window' : 'Maximize window'"
          @click="toggleMaximizeWindow"
        >
          <Square class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          class="tauri-titlebar-button tauri-titlebar-button-close"
          aria-label="Close window"
          @click="closeWindow"
        >
          <X class="h-4 w-4" />
        </button>
      </div>
    </div>

    <LoginModal :visible="!chatStore.localUsername" v-model:username="usernameInput" @login="login" />

    <CreateServerModal
      v-model:visible="showCreateServerModal"
      v-model:server-address="newServerAddress"
      :error-message="chatStore.lastError"
      @create="handleCreateServer"
    />

    <ServerSettingsModal v-if="serverSettingsSection !== null" />
    <UserSettingsModal v-if="userSettingsSection !== null" />

    <InviteModal
      v-if="showInviteModal"
      :server-name="activeServer.name"
      :server-address="activeServer.address"
      @close="showInviteModal = false"
    />

    <dialog v-if="webrtcStore.cameraChoices.length" aria-labelledby="camera-choice-title"
      class="m-auto w-96 max-w-[92vw] rounded-xl border border-white/10 bg-zinc-900 p-5 text-zinc-100 shadow-xl backdrop:bg-black/70"
      @vue:mounted="(node: import('vue').VNode) => node.el?.showModal()" @cancel.prevent="webrtcStore.chooseCamera(null)">
      <h2 id="camera-choice-title" class="font-semibold">Choose a camera</h2>
      <p class="mt-1 mb-4 text-sm text-zinc-400">Select the camera to share in this voice channel.</p>
      <button v-for="(device, index) in webrtcStore.cameraChoices" :key="device.deviceId"
        class="mb-2 flex w-full items-center gap-3 rounded-lg bg-zinc-800 px-3 py-3 text-left text-sm hover:bg-indigo-600 focus-visible:outline-indigo-400"
        @click="webrtcStore.chooseCamera(device.deviceId)">
        <span class="font-mono text-xs text-zinc-300">{{ index + 1 }}</span>{{ device.label || `Camera ${index + 1}` }}
      </button>
      <button class="mt-2 w-full rounded py-2 text-sm text-zinc-300 hover:bg-zinc-800" autofocus @click="webrtcStore.chooseCamera(null)">Cancel</button>
    </dialog>

    <RolePreviewBanner v-if="chatStore.rolePreview" />
    <div class="flex min-h-0 min-w-0 flex-1 overflow-hidden relative">
      <ServerListSidebar v-show="!isPhone || !contentOpen" :phone-layout="isPhone" @open-create-server="showCreateServerModal = true" />

      <div v-if="!inMessages && (chatStore.isConnecting || chatStore.isAuthPending || chatStore.isInitialSyncPending)" class="absolute inset-y-0 right-0 z-50 flex flex-col items-center justify-center bg-zinc-900/80 backdrop-blur-xs" :class="isPhone && contentOpen ? 'left-0' : 'left-[72px]'">
        <div class="w-12 h-12 border-4 border-indigo-500/30 border-t-indigo-500 rounded-full animate-spin mb-4"></div>
        <p class="text-zinc-300 font-medium animate-pulse">Connecting to server...</p>
      </div>

      <div v-if="!inMessages && chatStore.activeConnectionId && !chatStore.isConnected && !chatStore.isConnecting && !chatStore.isAuthPending && !chatStore.isInitialSyncPending" class="absolute top-0 right-0 z-50 flex items-center justify-center bg-red-500/90 text-white px-4 py-2 shadow-md phone:top-14" :class="isPhone && contentOpen ? 'left-0' : 'left-[72px]'">
        <AlertCircle class="w-4 h-4 mr-2 shrink-0" />
        <p class="text-sm font-medium">
          {{ chatStore.connectionError || 'Disconnected from server. Trying to reconnect...' }}
        </p>
      </div>

      <div v-if="signInError" role="alert" class="absolute top-0 right-0 z-50 flex items-center justify-center bg-red-600 px-4 py-2 text-white shadow-md phone:top-14" :class="isPhone && contentOpen ? 'left-0' : 'left-[72px]'">
        <AlertCircle class="mr-2 h-4 w-4 shrink-0" />
        <p class="text-sm font-medium">{{ signInError }}</p>
      </div>

      <div v-if="chatStore.moderationNotice" class="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-xs">
        <div class="bg-zinc-950 border border-white/10 p-6 rounded-xl shadow-2xl w-[400px] max-w-[95vw] max-h-[95vh] overflow-y-auto">
          <h2 class="text-xl font-bold text-white mb-2">{{ chatStore.moderationNotice.title }}</h2>
          <p class="text-sm text-zinc-400 mb-6">{{ chatStore.moderationNotice.message }}</p>
          <div class="flex justify-end">
            <button
              @click="chatStore.clearModerationNotice()"
              class="bg-indigo-500 hover:bg-indigo-600 text-white px-5 py-2 rounded-sm text-sm font-medium"
            >
              OK
            </button>
          </div>
        </div>
      </div>

      <RouterView v-if="inMessages" @open-settings="openUserSettings()" />
      <ChannelListSidebar v-else
        v-show="!isPhone || !contentOpen"
        :phone-layout="isPhone"
        :can-open-server-settings="canOpenServerSettings"
        :can-manage-channels="canManageChannels"
        @open-server-settings="openServerSettings()"
        @open-invite="showInviteModal = true"
        @remove-server="handleRemoveServer"
        @open-admin="openUserSettings(canOpenServerSettings ? 'server' : 'general')"
        @open-channel="openContent()"
        @reopen-voice="reopenVoiceChannel"
      />

      <main v-if="!inMessages && !phoneDriveChannel" v-show="contentOpen" class="content-pane flex min-w-0 flex-1 bg-zinc-900 border-l border-white/5 phone:border-l-0">
        <div class="flex flex-1 flex-col min-w-0">
          <ModerationBar />
          <RouterView class="min-h-0" @open-members="showMembers = true" />
        </div>

        <template v-if="shouldShowMemberList">
          <div v-if="showMembers" class="absolute inset-0 z-30 bg-black/60 lg:hidden" @click="showMembers = false"></div>
          <MemberListSidebar class="max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-[min(17.5rem,85vw)] max-lg:shadow-2xl" :class="showMembers ? 'members-drawer' : 'max-lg:hidden'" />
        </template>
      </main>
      <div v-if="phoneDriveOpen && phoneDriveChannel" class="phone-drive-overlay fixed inset-0 z-40 flex min-h-0 flex-col overflow-hidden bg-zinc-950" role="dialog" aria-modal="true" :aria-label="`Drive Together: ${phoneDriveChannel.name}`" @keydown.esc.stop.prevent="closeContent">
        <button ref="phoneBackButton" type="button" class="phone-drive-back absolute z-30 flex h-11 w-11 items-center justify-center rounded-xl text-zinc-300 hover:bg-zinc-800 hover:text-white" aria-label="Back to servers and channels" @click="closeContent"><ArrowLeft class="h-5 w-5" /></button>
        <DriveTogetherPanel :key="`${chatStore.activeConnectionId}:${phoneDriveChannel.id}`" :channel-id="phoneDriveChannel.id" :channel-name="phoneDriveChannel.name" phone-layout @back="closeContent" />
      </div>
    </div>

    <CameraOrientationDialog />
    <AppContextMenu />
    <AppDialogs />
  </div>
</template>

<style scoped>
.phone-layout {
  padding-top: env(safe-area-inset-top, 0px);
  padding-left: env(safe-area-inset-left, 0px);
  padding-right: env(safe-area-inset-right, 0px);
}
.phone-layout .content-pane {
  padding-bottom: env(safe-area-inset-bottom, 0px);
}
@media (max-width: 1023px) {
  .members-drawer {
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
}
@media (max-width: 1023px) and (prefers-reduced-motion: no-preference) {
  .members-drawer {
    animation: members-in 160ms ease-out;
  }
}
@keyframes members-in {
  from { transform: translateX(100%); }
}
.phone-drive-overlay {
  height: 100vh;
  height: 100dvh;
  padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
}
.phone-drive-back {
  top: calc(12px + env(safe-area-inset-top, 0px));
  left: calc(12px + env(safe-area-inset-left, 0px));
}
</style>
