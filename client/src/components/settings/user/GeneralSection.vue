<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import KeptFilesSetting from './KeptFilesSetting.vue'
import EmojiPickerPanel, { preloadEmojiPicker } from '../../common/EmojiPickerPanel.vue'
import { useChatStore } from '../../../stores/chat'
import { autoConnectLastServer } from '../../../utils/preferences'
import { getAutostart, setAutostart } from '../../../utils/desktop'
import { imageBlobToDataUrl } from '../../../utils/imageWorkerClient'

type TwemojiPickerSelection = {
  i?: string
}

const chatStore = useChatStore()
const editedUsername = ref(chatStore.localUsername || '')
const editedStatusEmoji = ref(chatStore.localStatusEmoji || '')
const editedStatusText = ref(chatStore.localStatusText || '')
const autostart = ref<boolean | null>(null)

const changeAutostart = async (event: Event) => {
  const input = event.target as HTMLInputElement
  autostart.value = await setAutostart(input.checked)
  input.checked = autostart.value === true
}

const avatarInput = ref<HTMLInputElement | null>(null)
const avatarPreviewUrl = ref<string | null>(chatStore.getLocalAvatar() ?? chatStore.currentUser?.avatar_url ?? null)
const avatarPreviewLoadFailed = ref(false)
const avatarStatus = ref<string | null>(null)
const avatarError = ref<string | null>(null)
let avatarSelectionToken = 0
const statusEmojiPickerOpen = ref(false)
const statusEmojiPickerRef = ref<HTMLElement | null>(null)
void getAutostart().then(value => { autostart.value = value })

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

const handleAvatarPreviewError = () => {
  avatarPreviewLoadFailed.value = true
}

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

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
})
</script>

<template>
  <div class="space-y-6 max-w-2xl">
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
          <input type="checkbox" v-model="autoConnectLastServer" class="sr-only peer" />
          <div class="w-11 h-6 bg-zinc-800 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-500"></div>
        </div>
      </label>
      <label v-if="autostart !== null" class="mt-4 flex items-center justify-between gap-4 cursor-pointer text-sm font-medium text-zinc-200">
        Start Roguecord with Windows
        <input type="checkbox" :checked="autostart" class="size-4 accent-indigo-500" @change="changeAutostart" />
      </label>
    </div>

    <KeptFilesSetting />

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
</template>
