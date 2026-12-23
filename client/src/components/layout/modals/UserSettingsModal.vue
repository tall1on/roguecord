<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Car, X } from 'lucide-vue-next'
import EmojiPickerPanel, { preloadEmojiPicker } from '../../common/EmojiPickerPanel.vue'
import { useChatStore } from '../../../stores/chat'
import { getAutostart, setAutostart } from '../../../utils/desktop'
import { useWebRtcStore } from '../../../stores/webrtc'
import { useDriveTracksStore } from '../../../stores/driveTracks'
import type { DriveTrack, DriveTrackVote } from '../../../utils/driveTracks'
import { imageBlobToDataUrl } from '../../../utils/imageWorkerClient'

type TwemojiPickerSelection = {
  i?: string
}

type SettingsSection = 'general' | 'audio' | 'connections' | 'drive' | 'identity' | 'server'

const props = defineProps<{
  visible: boolean
  activeSection?: SettingsSection
  autoConnectLastServer: boolean
}>()

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'update:activeSection', value: SettingsSection): void
  (e: 'update:autoConnectLastServer', value: boolean): void
}>()

const chatStore = useChatStore()
const webrtcStore = useWebRtcStore()
const driveTracksStore = useDriveTracksStore()
const TrackEditor = defineAsyncComponent(() => import('../../drive/TrackEditor.vue'))
const TrackList = defineAsyncComponent(() => import('../../drive/TrackList.vue'))
const trackEditorOpen = ref(false)
const editingTrack = ref<DriveTrack | null>(null)
const openTrackEditor = (track: DriveTrack | null) => {
  editingTrack.value = track
  trackEditorOpen.value = true
}
const handleTrackSaved = () => {
  trackEditorOpen.value = false
  editingTrack.value = null
}
const handleTrackVote = (track: DriveTrack, value: DriveTrackVote | 0) => { void driveTracksStore.vote(track.id, value) }
const handleTrackDelete = async (track: DriveTrack) => {
  if (!window.confirm(`Delete “${track.name}” from the server? This cannot be undone.`)) return
  await driveTracksStore.remove(track.id)
}
// Phones scroll the sections sideways, where the open one may start out of view.
const sectionTabs = ref<HTMLElement | null>(null)
watch([sectionTabs, () => props.activeSection], ([tabs]) => {
  tabs?.querySelector('.bg-zinc-800')?.scrollIntoView({ block: 'nearest', inline: 'center' })
}, { flush: 'post' })

watch(() => props.activeSection, (section) => {
  if (section === 'drive') void driveTracksStore.load()
})

const editedUsername = ref(chatStore.localUsername || '')
const editedStatusEmoji = ref(chatStore.localStatusEmoji || '')
const editedStatusText = ref(chatStore.localStatusText || '')
const adminKeyInput = ref('')
const autostart = ref<boolean | null>(null)
void getAutostart().then(value => { autostart.value = value })
const changeAutostart = async (event: Event) => {
  const input = event.target as HTMLInputElement
  autostart.value = await setAutostart(input.checked)
  input.checked = autostart.value === true
}
const identityStatus = ref<string | null>(null)
const identityError = ref<string | null>(null)
const identityImportInput = ref<HTMLInputElement | null>(null)
const avatarInput = ref<HTMLInputElement | null>(null)
const avatarPreviewUrl = ref<string | null>(chatStore.currentUser?.avatar_url ?? null)
const avatarPreviewLoadFailed = ref(false)
const avatarStatus = ref<string | null>(null)
const avatarError = ref<string | null>(null)
const driverAvatarInput = ref<HTMLInputElement | null>(null)
const driverAvatarPreviewUrl = ref<string | null>(chatStore.currentUser?.driver_avatar_url ?? null)
const driverAvatarPreviewLoadFailed = ref(false)
const driverAvatarStatus = ref<string | null>(null)
const driverAvatarError = ref<string | null>(null)
let avatarSelectionToken = 0
let driverAvatarSelectionToken = 0
const statusEmojiPickerOpen = ref(false)
const statusEmojiPickerRef = ref<HTMLElement | null>(null)

const rotating = ref(false)
const confirmRotation = ref(false)

const saveUsernamePreference = () => {
  if (editedUsername.value.trim()) {
    chatStore.saveLocalUsername(editedUsername.value.trim())
  }
}

const saveStatusPreference = () => {
  void chatStore.saveStatusPreference({
    statusEmoji: editedStatusEmoji.value || null,
    statusText: editedStatusText.value || null
  })
}

const toggleStatusEmojiPicker = () => {
  statusEmojiPickerOpen.value = !statusEmojiPickerOpen.value
}

const closeStatusEmojiPicker = () => {
  statusEmojiPickerOpen.value = false
}

const selectStatusEmoji = (emoji: string) => {
  editedStatusEmoji.value = emoji
  closeStatusEmojiPicker()
}

const handleStatusEmojiSelection = (selection: TwemojiPickerSelection) => {
  const emoji = selection.i
  if (!emoji) {
    return
  }

  selectStatusEmoji(emoji)
}

const clearStatusEmoji = () => {
  editedStatusEmoji.value = ''
  closeStatusEmojiPicker()
}

const handleDocumentPointerDown = (event: PointerEvent) => {
  if (!statusEmojiPickerOpen.value) {
    return
  }

  const target = event.target
  if (!(target instanceof Node)) {
    return
  }

  if (statusEmojiPickerRef.value?.contains(target)) {
    return
  }

  closeStatusEmojiPicker()
}

const resetAvatarMessages = () => {
  avatarStatus.value = null
  avatarError.value = null
}

const promptAvatarSelection = () => {
  resetAvatarMessages()
  avatarInput.value?.click()
}

const clearAvatar = () => {
  avatarSelectionToken += 1
  void chatStore.saveLocalAvatar(null)
  avatarPreviewUrl.value = null
  avatarPreviewLoadFailed.value = false
  avatarStatus.value = 'Profile picture will be removed when you save your profile changes.'
  avatarError.value = null
  if (avatarInput.value) {
    avatarInput.value.value = ''
  }
}

const handleAvatarSelected = async (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0] ?? null

  if (!file) {
    return
  }

  const lowerType = (file.type || '').toLowerCase()
  if (lowerType !== 'image/png' && lowerType !== 'image/jpeg' && lowerType !== 'image/gif') {
    avatarError.value = 'Profile picture must be a PNG, JPG, or GIF image.'
    avatarStatus.value = null
    target.value = ''
    return
  }

  if (file.size > 10 * 1024 * 1024) {
    avatarError.value = 'Profile picture must be 10MB or smaller.'
    avatarStatus.value = null
    target.value = ''
    return
  }

  const selectionToken = ++avatarSelectionToken
  let result: string | null = null
  try {
    result = await imageBlobToDataUrl(file, { maxSide: 1024 })
  } catch (_error) {
    result = null
  }

  if (selectionToken !== avatarSelectionToken) {
    return
  }

  if (!result) {
    avatarError.value = 'Failed to read selected profile picture.'
    avatarStatus.value = null
    target.value = ''
    return
  }

  if (!/^data:image\/(png|jpeg|gif);base64,/i.test(result)) {
    avatarError.value = 'Profile picture must be a PNG, JPG, or GIF image.'
    avatarStatus.value = null
    target.value = ''
    return
  }

  void chatStore.saveLocalAvatar(result)
  avatarPreviewUrl.value = result
  avatarPreviewLoadFailed.value = false
  avatarStatus.value = 'Profile picture selected. Save your profile changes to upload it to the server.'
  avatarError.value = null
  target.value = ''
}

const handleAdminKeySubmit = () => {
  if (adminKeyInput.value.trim()) {
    chatStore.submitAdminKey(adminKeyInput.value.trim())
    adminKeyInput.value = ''
  }
}

const handleAvatarPreviewError = () => {
  avatarPreviewLoadFailed.value = true
}

const resetDriverAvatarMessages = () => {
  driverAvatarStatus.value = null
  driverAvatarError.value = null
}

const promptDriverAvatarSelection = () => {
  resetDriverAvatarMessages()
  driverAvatarInput.value?.click()
}

const clearDriverAvatar = () => {
  driverAvatarSelectionToken += 1
  void chatStore.saveLocalDriverAvatar(null)
  driverAvatarPreviewUrl.value = null
  driverAvatarPreviewLoadFailed.value = false
  driverAvatarStatus.value = 'Driver avatar will be removed when you reconnect to the server.'
  driverAvatarError.value = null
  if (driverAvatarInput.value) {
    driverAvatarInput.value.value = ''
  }
}

const handleDriverAvatarSelected = async (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0] ?? null

  if (!file) {
    return
  }

  const lowerType = (file.type || '').toLowerCase()
  if (lowerType !== 'image/png' && lowerType !== 'image/jpeg') {
    driverAvatarError.value = 'Driver avatar must be a PNG or JPG image.'
    driverAvatarStatus.value = null
    target.value = ''
    return
  }

  if (file.size > 10 * 1024 * 1024) {
    driverAvatarError.value = 'Driver avatar must be 10MB or smaller.'
    driverAvatarStatus.value = null
    target.value = ''
    return
  }

  const selectionToken = ++driverAvatarSelectionToken
  let result: string | null = null
  try {
    result = await imageBlobToDataUrl(file, { maxSide: 1024 })
  } catch (_error) {
    result = null
  }

  if (selectionToken !== driverAvatarSelectionToken) {
    return
  }

  if (!result) {
    driverAvatarError.value = 'Failed to read selected driver avatar.'
    driverAvatarStatus.value = null
    target.value = ''
    return
  }

  if (!/^data:image\/(png|jpeg);base64,/i.test(result)) {
    driverAvatarError.value = 'Driver avatar must be a PNG or JPG image.'
    driverAvatarStatus.value = null
    target.value = ''
    return
  }

  void chatStore.saveLocalDriverAvatar(result)
  driverAvatarPreviewUrl.value = result
  driverAvatarPreviewLoadFailed.value = false
  driverAvatarStatus.value = 'Driver avatar selected. It uploads to the server the next time you connect.'
  driverAvatarError.value = null
  target.value = ''
}

const handleDriverAvatarPreviewError = () => {
  driverAvatarPreviewLoadFailed.value = true
}

const resetIdentityMessages = () => {
  confirmRotation.value = false
  identityStatus.value = null
  identityError.value = null
}

const rotateIdentity = async () => {
  resetIdentityMessages()
  rotating.value = true
  try {
    await chatStore.rotateIdentity()
    identityStatus.value = 'New key saved. Export a fresh backup. Each updated server will migrate your account when you reconnect.'
  } catch (error) {
    identityError.value = error instanceof Error ? error.message : 'Could not save your new key. Check vault access and reload.'
  } finally {
    rotating.value = false
  }
}

const downloadIdentity = () => {
  resetIdentityMessages()
  const identity = chatStore.getStoredIdentityExport()

  if (!identity) {
    identityError.value = 'No client identity is available to export yet.'
    return
  }

  const blob = new Blob([JSON.stringify(identity, null, 2)], { type: 'application/json' })
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  link.href = url
  link.download = `roguecord-identity-${timestamp}.json`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.URL.revokeObjectURL(url)
  identityStatus.value = 'Client identity exported successfully.'
}

const promptIdentityImport = () => {
  resetIdentityMessages()
  identityImportInput.value?.click()
}

const handleIdentityFileSelected = (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0] ?? null

  if (!file) {
    return
  }

  const confirmed = window.confirm('Importing this identity will overwrite your current client identity. You may need to reconnect for all servers to recognize the new identity. Continue?')
  if (!confirmed) {
    target.value = ''
    return
  }

  void applyIdentityImport(file, target)
}

const applyIdentityImport = async (file: File, input: HTMLInputElement) => {
  resetIdentityMessages()

  try {
    const fileText = await file.text()
    await chatStore.importStoredIdentity(fileText)

    identityStatus.value = 'Client identity imported. Reconnect to active servers to start using it everywhere.'
  } catch (error) {
    identityError.value = error instanceof Error ? error.message : 'Failed to import identity file.'
  } finally {
    input.value = ''
  }
}

const handleInputDeviceChange = async (event: Event) => {
  const target = event.target as HTMLSelectElement
  await webrtcStore.setInputDevice(target.value)
}

const handleOutputDeviceChange = async (event: Event) => {
  const target = event.target as HTMLSelectElement
  await webrtcStore.setOutputDevice(target.value)
}

const handleInputVolumeChange = (event: Event) => {
  const target = event.target as HTMLInputElement
  webrtcStore.setInputVolume(Number(target.value))
}

const handleOutputVolumeChange = (event: Event) => {
  const target = event.target as HTMLInputElement
  webrtcStore.setOutputVolume(Number(target.value))
}

const VoiceControls = defineAsyncComponent(() => import('./VoiceControls.vue'))
const voice = computed(() => webrtcStore.voiceSettings)

watch(() => chatStore.localUsername, (value) => {
  editedUsername.value = value || ''
})

watch(() => chatStore.localStatusEmoji, (value) => {
  editedStatusEmoji.value = value || ''
})

watch(() => chatStore.localStatusText, (value) => {
  editedStatusText.value = value || ''
})

watch(() => chatStore.currentUser?.avatar_url, (value) => {
  avatarPreviewUrl.value = chatStore.getLocalAvatar() ?? value ?? null
  avatarPreviewLoadFailed.value = false
})

watch(() => chatStore.currentUser?.driver_avatar_url, (value) => {
  driverAvatarPreviewUrl.value = chatStore.getLocalDriverAvatar() ?? value ?? null
  driverAvatarPreviewLoadFailed.value = false
})

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
})
</script>

<template>
  <div v-if="visible" class="fixed inset-0 z-50 bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-4 phone-sheet">
    <div class="w-full max-w-5xl h-[min(760px,94vh)] phone:h-full bg-zinc-950 border border-white/5 phone:border-0 rounded-2xl phone:rounded-none shadow-2xl overflow-hidden flex phone:flex-col">
      <div class="contents phone:flex phone:shrink-0 phone:items-center phone:gap-1 phone:border-b phone:border-white/5 phone:bg-zinc-900 phone:pr-2">
      <aside ref="sectionTabs" class="w-64 bg-zinc-900 border-r border-white/5 p-3 phone:p-2 flex flex-col phone:flex-row gap-1 overflow-y-auto custom-scrollbar phone:w-auto phone:min-w-0 phone:flex-1 phone:border-r-0 phone:overflow-x-auto phone:[scrollbar-width:none]">
        <div class="phone:hidden px-3 py-2 text-xs font-bold text-zinc-400 uppercase tracking-widest mb-1">User Settings</div>
        
        <button 
          @click="emit('update:activeSection', 'general')" 
          class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200" 
          :class="activeSection === 'general' ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
        >General</button>
        
        <button 
          @click="emit('update:activeSection', 'audio')" 
          class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200" 
          :class="activeSection === 'audio' ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
        >Audio & Voice</button>
        
        <button 
          @click="emit('update:activeSection', 'drive')" 
          class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200" 
          :class="activeSection === 'drive' ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
        >Drive Together</button>
        
        <button 
          @click="emit('update:activeSection', 'connections')" 
          class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200" 
          :class="activeSection === 'connections' ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
        >Connections</button>

        <button 
          @click="emit('update:activeSection', 'identity')" 
          class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200" 
          :class="activeSection === 'identity' ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
        >Identity</button>
        
        <div class="phone:hidden my-2 border-t border-white/5"></div>
        
        <button 
          @click="emit('update:activeSection', 'server')" 
          class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200" 
          :class="activeSection === 'server' ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
        >Server Tools</button>
      </aside>
      <button type="button" class="hidden phone:grid h-11 w-11 shrink-0 place-items-center rounded-xl text-zinc-300 hover:bg-zinc-800" aria-label="Close settings" @click="emit('update:visible', false)"><X class="h-5 w-5" /></button>
      </div>

      <section class="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-8 phone:p-4 bg-zinc-950/50 relative">
        <button 
          @click="emit('update:visible', false)" 
          class="phone:hidden absolute top-6 right-6 w-8 h-8 flex items-center justify-center rounded-full border border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-white hover:border-zinc-700 transition-all duration-200"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>

        <div class="mb-8 pr-12 phone:mb-5 phone:pr-0">
          <h2 class="text-2xl font-bold text-white tracking-tight">
            {{
              activeSection === 'general' ? 'General Settings'
              : activeSection === 'audio' ? 'Audio & Voice'
              : activeSection === 'drive' ? 'Drive Together'
              : activeSection === 'connections' ? 'Connections'
              : activeSection === 'identity' ? 'Client Identity'
              : 'Server Tools'
            }}
          </h2>
          <p class="text-sm text-zinc-400 mt-2">
            {{
              activeSection === 'general' ? 'Basic client behavior and profile defaults.'
              : activeSection === 'audio' ? 'Input/output devices, gain and voice cleanup.'
              : activeSection === 'drive' ? 'Pick the car image shown for you as a driver on Drive Together maps.'
              : activeSection === 'connections' ? 'Manage your saved servers and quick connect.'
              : activeSection === 'identity' ? 'Export or replace the cryptographic identity used to authenticate this client.'
              : 'Admin and maintenance actions for active servers.'
            }}
          </p>
        </div>

        <div v-if="activeSection === 'general'" class="space-y-6 max-w-2xl">
          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
            <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-3">Display Name</label>
            <div class="flex gap-3">
              <input v-model="editedUsername" @keyup.enter="saveUsernamePreference" type="text" class="min-w-0 flex-1 bg-zinc-950 text-white p-2.5 rounded-lg border border-white/10 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all font-medium" placeholder="Your local username" />
              <button @click="saveUsernamePreference" class="bg-indigo-600 hover:bg-indigo-500 text-white px-5 rounded-lg font-medium transition-colors duration-200 shadow-xs">Save</button>
            </div>

            <div class="mt-5 border-t border-white/5 pt-5 space-y-4">
              <div>
                <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-3">Status Emoji</label>
                <div class="flex gap-3">
                  <div ref="statusEmojiPickerRef" class="relative shrink-0">
                    <div class="flex gap-2">
                      <button
                        type="button"
                        @click="toggleStatusEmojiPicker"
                        @pointerenter="preloadEmojiPicker"
                        @focus="preloadEmojiPicker"
                        class="w-14 h-[46px] bg-zinc-950 text-white rounded-lg border border-white/10 hover:border-indigo-500/40 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all text-xl flex items-center justify-center"
                        :aria-expanded="statusEmojiPickerOpen"
                        aria-haspopup="dialog"
                        aria-label="Choose status emoji"
                      >
                        <span v-twemoji="editedStatusEmoji || '😀'" class="inline-flex items-center justify-center"></span>
                      </button>
                      <input v-model="editedStatusEmoji" @keyup.enter="saveStatusPreference" type="hidden" maxlength="16" class="w-24 bg-zinc-950 text-white p-2.5 rounded-lg border border-white/10 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all text-center text-lg" placeholder="😀" />
                    </div>

                    <EmojiPickerPanel
                      :open="statusEmojiPickerOpen"
                      class="left-0 top-full mt-2"
                      action="Clear"
                      @action="clearStatusEmoji"
                      @select="handleStatusEmojiSelection"
                    />
                  </div>
                  <input v-model="editedStatusText" @keyup.enter="saveStatusPreference" type="text" maxlength="120" class="min-w-0 flex-1 bg-zinc-950 text-white p-2.5 rounded-lg border border-white/10 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all font-medium" placeholder="Set a short status message" />
                  <button @click="saveStatusPreference" class="bg-indigo-600 hover:bg-indigo-500 text-white px-5 rounded-lg font-medium transition-colors duration-200 shadow-xs">Save</button>
                </div>
                <p class="text-xs text-zinc-500 mt-2">Use the picker for quick selection or type manually. Saved locally and synced on the next connection, matching the existing profile preference flow.</p>
              </div>
            </div>
          </div>

          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
            <label class="flex items-center justify-between cursor-pointer group">
              <div>
                <span class="text-sm font-medium text-zinc-200 group-hover:text-white transition-colors">Auto-connect to last server on startup</span>
                <p class="text-xs text-zinc-500 mt-1">Automatically join the last server you were connected to when you open the app.</p>
              </div>
              <div class="relative inline-flex items-center cursor-pointer">
                <input type="checkbox" :checked="autoConnectLastServer" @change="e => emit('update:autoConnectLastServer', (e.target as HTMLInputElement).checked)" class="sr-only peer" />
                <div class="w-11 h-6 bg-zinc-800 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-500"></div>
              </div>
            </label>
            <label v-if="autostart !== null" class="mt-4 flex items-center justify-between gap-4 cursor-pointer text-sm font-medium text-zinc-200">
              Start Roguecord with Windows
              <input type="checkbox" :checked="autostart" class="size-4 accent-indigo-500" @change="changeAutostart" />
            </label>
          </div>

          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-4">
            <div>
              <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-3">Profile Picture</label>
              <p class="text-sm text-zinc-500">PNG, JPG, and GIF images up to 10MB are synced to the server when you connect.</p>
            </div>

            <div class="flex items-center gap-4">
              <div class="w-16 h-16 rounded-full overflow-hidden border border-white/10 bg-indigo-500/20 text-indigo-300 flex items-center justify-center text-xl font-bold">
                <img
                  v-if="avatarPreviewUrl && !avatarPreviewLoadFailed"
                  :src="avatarPreviewUrl"
                  alt="Profile preview"
                  class="w-full h-full object-cover"
                  @error="handleAvatarPreviewError"
                />
                <span v-else>{{ (editedUsername || chatStore.currentUser?.username || '?').charAt(0).toUpperCase() }}</span>
              </div>

              <div class="flex flex-wrap gap-3">
                <button @click="promptAvatarSelection" class="bg-indigo-600 hover:bg-indigo-500 text-white px-5 py-2.5 rounded-lg font-medium transition-colors duration-200 shadow-xs">
                  Upload
                </button>
                <button @click="clearAvatar" :disabled="!avatarPreviewUrl" class="bg-zinc-800 hover:bg-zinc-700 text-white px-5 py-2.5 rounded-lg font-medium transition-colors duration-200 border border-white/10 disabled:opacity-50 disabled:cursor-not-allowed">
                  Remove
                </button>
                <input ref="avatarInput" type="file" accept="image/png,image/jpeg,image/gif,.png,.jpg,.jpeg,.gif" class="hidden" @change="handleAvatarSelected" />
              </div>
            </div>

            <div v-if="avatarStatus" class="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
              {{ avatarStatus }}
            </div>

            <div v-if="avatarError" class="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
              {{ avatarError }}
            </div>
          </div>
        </div>

        <div v-else-if="activeSection === 'audio'" class="space-y-6 max-w-2xl">
          
          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
            <div class="flex items-center justify-between mb-4">
              <h3 class="text-sm font-bold text-zinc-300 uppercase tracking-wider">Audio Devices</h3>
              <button @click="webrtcStore.refreshAudioDevices()" class="text-xs font-medium text-indigo-400 hover:text-indigo-300 transition-colors bg-indigo-500/10 hover:bg-indigo-500/20 px-3 py-1.5 rounded-md">Refresh Devices</button>
            </div>

            <div class="space-y-5">
              <div>
                <label class="block text-xs font-semibold text-zinc-400 mb-2 uppercase tracking-wide">Input Device</label>
                <div class="relative">
                  <select :value="webrtcStore.selectedInputDeviceId" @change="handleInputDeviceChange" class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all">
                    <option value="default">System Default</option>
                    <option v-if="webrtcStore.selectedInputDeviceId !== 'default' && !webrtcStore.availableInputDevices.some(d => d.deviceId === webrtcStore.selectedInputDeviceId)" :value="webrtcStore.selectedInputDeviceId">Saved input (not detected)</option>
                    <option v-for="device in webrtcStore.availableInputDevices" :key="device.deviceId" :value="device.deviceId">{{ device.label || `Input ${device.deviceId.slice(0, 8)}` }}</option>
                  </select>
                  <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
                    <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
                  </div>
                </div>
              </div>

              <div>
                <label class="block text-xs font-semibold text-zinc-400 mb-2 uppercase tracking-wide">Output Device</label>
                <div class="relative">
                  <select :value="webrtcStore.selectedOutputDeviceId" @change="handleOutputDeviceChange" :disabled="!webrtcStore.canSelectOutputDevice" class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all disabled:opacity-50">
                    <option value="default">System Default</option>
                    <option v-for="device in webrtcStore.availableOutputDevices" :key="device.deviceId" :value="device.deviceId">{{ device.label || `Output ${device.deviceId.slice(0, 8)}` }}</option>
                  </select>
                  <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
                    <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-6">
            <div v-if="voice.profile !== 'Studio'">
              <div class="flex items-center justify-between text-xs font-medium text-zinc-400 mb-2"><span>Input Volume</span><span class="text-white">{{ webrtcStore.inputVolume }}%</span></div>
              <input type="range" min="0" max="200" step="1" :value="webrtcStore.inputVolume" @input="handleInputVolumeChange" class="w-full accent-indigo-500 h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer" />
            </div>
            
            <div class="pt-2">
              <div class="flex items-center justify-between text-xs font-medium text-zinc-400 mb-2"><span>Output Volume</span><span class="text-white">{{ webrtcStore.outputVolume }}%</span></div>
              <input type="range" min="0" max="100" step="1" :value="webrtcStore.outputVolume" @input="handleOutputVolumeChange" class="w-full accent-indigo-500 h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer" />
            </div>
            
            <VoiceControls />
          </div>

          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
            <label class="flex items-center justify-between cursor-pointer group mb-4 pb-4 border-b border-white/5">
              <div>
                <span class="text-sm font-medium text-zinc-200">Allow microphone fallback</span>
                <p class="text-xs text-zinc-400 mt-1">Use the system microphone if the selected device disconnects.</p>
              </div>
              <div class="relative inline-flex items-center cursor-pointer">
                <input type="checkbox" v-model="voice.fallback" class="sr-only peer" />
                <div class="w-9 h-5 bg-zinc-800 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-500"></div>
              </div>
            </label>

            <div v-if="voice.profile !== 'Studio'" class="space-y-4 mb-6">
              <label class="flex items-center justify-between cursor-pointer group">
                <span class="text-sm text-zinc-400 group-hover:text-zinc-300 transition-colors">WebRTC Echo Cancellation</span>
                <div class="relative inline-flex items-center cursor-pointer">
                  <input type="checkbox" v-model="voice.echo" class="sr-only peer" />
                  <div class="w-9 h-5 bg-zinc-800 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-500"></div>
                </div>
              </label>
              
              <label class="flex items-center justify-between cursor-pointer group">
                <span class="text-sm text-zinc-400">Automatic sensitivity</span>
                <div class="relative inline-flex items-center cursor-pointer">
                  <input type="checkbox" v-model="voice.adaptive" class="sr-only peer" />
                  <div class="w-9 h-5 bg-zinc-800 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-500"></div>
                </div>
              </label>
              
              <label class="flex items-center justify-between cursor-pointer group">
                <span class="text-sm text-zinc-400 group-hover:text-zinc-300 transition-colors">Automatic Gain Control</span>
                <div class="relative inline-flex items-center cursor-pointer">
                  <input type="checkbox" v-model="voice.leveling" class="sr-only peer" />
                  <div class="w-9 h-5 bg-zinc-800 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-500"></div>
                </div>
              </label>
            </div>

            <div v-if="voice.profile !== 'Studio'" class="pt-4 border-t border-white/5">
              <label class="flex items-center justify-between cursor-pointer group mb-4">
                <div>
                  <span class="text-sm font-medium text-zinc-200 group-hover:text-white transition-colors">Enable Noise Gate</span>
                  <p class="text-xs text-zinc-500 mt-1">Soft gate attenuates background noise during pauses.</p>
                </div>
                <div class="relative inline-flex items-center cursor-pointer">
                  <input type="checkbox" v-model="voice.gate" class="sr-only peer" />
                  <div class="w-9 h-5 bg-zinc-800 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-500"></div>
                </div>
              </label>
              
              <div v-if="!voice.adaptive && (voice.gate || voice.mode === 'Voice activity')" class="text-sm text-zinc-300">
                <label>Opening threshold: {{ voice.threshold }} dBFS
                  <input type="range" min="-60" max="-18" v-model.number="voice.threshold" class="w-full accent-indigo-500" />
                </label>
              </div>
            </div>
          </div>
        </div>

        <div v-else-if="activeSection === 'drive'" class="space-y-6 max-w-2xl">
          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-4">
            <div>
              <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-3">Driver Avatar</label>
              <p class="text-sm text-zinc-500">Upload a car image (PNG or JPG up to 10MB) that is shown next to your position on Drive Together maps. GIFs are not supported. It is synced to the server the next time you connect.</p>
            </div>

            <div class="flex items-center gap-4">
              <div class="w-20 h-20 rounded-xl overflow-hidden border border-white/10 bg-indigo-500/10 text-indigo-300 flex items-center justify-center">
                <img
                  v-if="driverAvatarPreviewUrl && !driverAvatarPreviewLoadFailed"
                  :src="driverAvatarPreviewUrl"
                  alt="Driver avatar preview"
                  class="w-full h-full object-cover"
                  @error="handleDriverAvatarPreviewError"
                />
                <Car v-else class="h-8 w-8" />
              </div>

              <div class="flex flex-wrap gap-3">
                <button @click="promptDriverAvatarSelection" class="bg-indigo-600 hover:bg-indigo-500 text-white px-5 py-2.5 rounded-lg font-medium transition-colors duration-200 shadow-xs">
                  Upload
                </button>
                <button @click="clearDriverAvatar" :disabled="!driverAvatarPreviewUrl" class="bg-zinc-800 hover:bg-zinc-700 text-white px-5 py-2.5 rounded-lg font-medium transition-colors duration-200 border border-white/10 disabled:opacity-50 disabled:cursor-not-allowed">
                  Remove
                </button>
                <input ref="driverAvatarInput" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" class="hidden" @change="handleDriverAvatarSelected" />
              </div>
            </div>

            <div v-if="driverAvatarStatus" class="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
              {{ driverAvatarStatus }}
            </div>

            <div v-if="driverAvatarError" class="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
              {{ driverAvatarError }}
            </div>

            <p class="text-xs text-zinc-500">Other drivers always see your car image. On your own screen it is hidden while the navigation close-up is active so the direction arrow stays clear.</p>
          </div>

          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-4">
            <div class="flex items-start justify-between gap-4">
              <div>
                <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-1">Track editor</label>
                <p class="text-sm text-zinc-500">Plan a route with a start, checkpoints and a finish, then share it as a server track that any driving room can navigate. Times start automatically at the start gate.</p>
              </div>
              <button type="button" class="shrink-0 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-indigo-500" @click="openTrackEditor(null)">New track</button>
            </div>
          </div>

          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-4">
            <div class="flex items-center justify-between gap-3">
              <div>
                <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-1">Shared tracks</label>
                <p class="text-sm text-zinc-500">Community tracks saved on this server. Upvote or downvote the ones you like; editing always creates a new version.</p>
              </div>
              <button type="button" class="shrink-0 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-semibold text-zinc-300 transition-colors hover:bg-zinc-800 disabled:opacity-50" :disabled="driveTracksStore.isLoading" @click="driveTracksStore.load()">{{ driveTracksStore.isLoading ? 'Loading…' : 'Refresh' }}</button>
            </div>
            <p v-if="driveTracksStore.lastError" class="rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-300" role="alert">{{ driveTracksStore.lastError }}</p>
            <TrackList
              :tracks="driveTracksStore.trackList"
              :can-delete="chatStore.currentUserIsAdmin"
              :busy="driveTracksStore.isSaving"
              empty-text="No tracks have been shared yet. Create the first one above."
              @vote="handleTrackVote"
              @edit="openTrackEditor"
              @delete="handleTrackDelete"
            />
          </div>

          <TrackEditor v-if="trackEditorOpen" :track="editingTrack" @close="trackEditorOpen = false" @saved="handleTrackSaved" />
        </div>

        <div v-else-if="activeSection === 'connections'" class="space-y-4 max-w-2xl">
          <div v-if="chatStore.savedConnections.length === 0" class="bg-zinc-900 border border-white/5 rounded-xl p-8 text-center text-zinc-500 shadow-xs flex flex-col items-center">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" class="mb-3 text-zinc-700 hover:text-zinc-600 transition-colors" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path></svg>
            <p>You have no saved server connections yet.</p>
          </div>
          
          <div v-for="connection in chatStore.savedConnections" :key="connection.id" class="bg-zinc-900 border border-white/5 hover:border-white/10 rounded-xl p-4 flex items-center justify-between gap-4 shadow-xs transition-colors group">
            <div class="min-w-0 flex flex-col">
              <div class="text-white font-bold tracking-wide truncate flex items-center gap-2">
                <span class="w-2 h-2 shrink-0 rounded-full" :class="chatStore.activeConnectionId === connection.id ? 'bg-green-500' : 'bg-zinc-600'"></span>
                {{ connection.name }}
              </div>
              <div class="text-xs text-zinc-500 truncate font-mono mt-0.5 ml-4">{{ connection.address }}</div>
            </div>
            
            <div class="flex shrink-0 items-center gap-2 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 touch:opacity-100! transition-opacity">
              <button @click="chatStore.connect(connection.address); emit('update:visible', false)" class="px-3.5 py-1.5 rounded-lg bg-white text-black hover:bg-zinc-200 text-sm font-medium transition-colors shadow-xs">
                Connect
              </button>
              <button @click="chatStore.removeSavedConnection(connection.id)" class="px-3 py-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-red-400/10 text-sm font-medium transition-colors">
                Remove
              </button>
            </div>
          </div>
        </div>

        <div v-else-if="activeSection === 'identity'" class="space-y-6 max-w-2xl">
          <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-4">
            <div>
              <h3 class="text-sm font-bold text-zinc-300 uppercase tracking-wider">Stored Identity</h3>
              <p class="text-sm text-zinc-400 mt-2">Vault: <code class="text-zinc-300 break-all">{{ chatStore.identityLocation }}</code></p>
            </div>

            <div class="rounded-lg border border-white/5 bg-zinc-950 p-4 space-y-2">
              <div class="flex items-center justify-between gap-4">
                <span class="text-xs font-semibold uppercase tracking-wider text-zinc-500">Status</span>
                <span class="text-sm font-medium" :class="chatStore.hasStoredIdentity ? 'text-emerald-400' : 'text-zinc-400'">
                  {{ chatStore.identityInfo?.algorithm ?? (chatStore.identityLoadError ? 'Unavailable' : 'ML-DSA-87 on first sign-in') }}
                </span>
              </div>
              <template v-if="chatStore.identityInfo">
                <div class="flex items-center justify-between gap-4">
                  <span class="text-xs font-semibold uppercase tracking-wider text-zinc-500">Migration keys</span>
                  <span class="text-sm text-zinc-300">{{ chatStore.identityInfo.retained }} retained</span>
                </div>
                <div class="pt-2 border-t border-white/5">
                  <span class="text-xs font-semibold uppercase tracking-wider text-zinc-500">SHA-256 fingerprint</span>
                  <code class="block mt-1 text-xs text-zinc-300 font-mono break-all select-all">{{ chatStore.identityInfo.fingerprint }}</code>
                </div>
              </template>
            </div>

            <div v-if="chatStore.hasStoredIdentity" class="space-y-3">
              <p class="text-sm text-zinc-400">{{ chatStore.canUpgradeIdentity ? 'Upgrade to post-quantum ML-DSA-87 signatures.' : 'You use the latest supported signature standard.' }} Old keys stay in your vault to prove ownership when you reconnect.</p>
              <button v-if="!confirmRotation" :disabled="rotating" @click="confirmRotation = true" class="bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2 rounded-lg font-medium disabled:opacity-50">
                {{ rotating ? 'Saving key...' : chatStore.canUpgradeIdentity ? 'Upgrade to ML-DSA-87' : 'Rotate key' }}
              </button>
              <div v-else class="rounded-lg border border-amber-500/20 p-3 text-sm text-amber-200">
                Only updated servers support ML-DSA-87. After migration, previous backups cannot sign in to that account. Export a new backup for your other devices.
                Private messages on this device stay, but your contacts see a new person, and messages still on their way to your old key are lost.
                <div class="flex gap-4 mt-3">
                  <button @click="rotateIdentity" class="font-semibold underline">Confirm key change</button>
                  <button @click="confirmRotation = false" class="text-zinc-300">Cancel</button>
                </div>
              </div>
            </div>

            <div v-if="identityStatus" class="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
              {{ identityStatus }}
            </div>

            <div v-if="identityError || chatStore.identityLoadError" role="alert" class="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
              {{ identityError || chatStore.identityLoadError }}
            </div>

            <div class="flex flex-wrap gap-3">
              <button :disabled="rotating || !chatStore.hasStoredIdentity" @click="downloadIdentity" class="bg-zinc-800 hover:bg-zinc-700 text-white px-5 py-2.5 rounded-lg font-medium disabled:opacity-50">
                Export Identity
              </button>
              <button :disabled="rotating" @click="promptIdentityImport" class="bg-zinc-800 hover:bg-zinc-700 text-white px-5 py-2.5 rounded-lg font-medium transition-colors duration-200 border border-white/10">
                Import Identity
              </button>
              <input ref="identityImportInput" type="file" accept="application/json,.json" class="hidden" @change="handleIdentityFileSelected" />
            </div>

            <p class="text-xs text-amber-300/80 bg-amber-500/10 border border-amber-500/20 rounded-lg px-4 py-3">
              Exports contain all private keys in plain text. Keep them secret. Importing replaces the entire vault.
            </p>
          </div>
        </div>

        <div v-else class="space-y-6 max-w-2xl">
          <div class="bg-indigo-500/10 border border-indigo-500/20 rounded-xl p-5 shadow-xs">
            <h3 class="flex items-center gap-2 text-sm font-bold text-indigo-400 uppercase tracking-widest mb-3">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
              Admin Authentication
            </h3>
            <p class="text-sm text-indigo-300/70 mb-4">Enter an administrative key to gain access to server management features like creating channels and managing user permissions.</p>
            
            <div class="flex gap-3">
              <input v-model="adminKeyInput" @keyup.enter="handleAdminKeySubmit" type="password" class="min-w-0 flex-1 bg-zinc-950 text-white p-2.5 rounded-lg border border-indigo-500/30 focus:outline-hidden focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 transition-all font-mono placeholder:font-sans" placeholder="Enter admin key" />
              <button @click="handleAdminKeySubmit" class="bg-indigo-600 hover:bg-indigo-500 text-white px-5 rounded-lg font-medium transition-colors duration-200 shadow-xs">Authenticate</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
