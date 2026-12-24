<script setup lang="ts">
import { defineAsyncComponent, ref, watch } from 'vue'
import { Car } from 'lucide-vue-next'
import { useChatStore } from '../../../stores/chat'
import { useDriveTracksStore } from '../../../stores/driveTracks'
import type { DriveTrack, DriveTrackVote } from '../../../utils/driveTracks'
import { imageBlobToDataUrl } from '../../../utils/imageWorkerClient'

const chatStore = useChatStore()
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

const driverAvatarInput = ref<HTMLInputElement | null>(null)
const driverAvatarPreviewUrl = ref<string | null>(chatStore.getLocalDriverAvatar() ?? chatStore.currentUser?.driver_avatar_url ?? null)
const driverAvatarPreviewLoadFailed = ref(false)
const driverAvatarStatus = ref<string | null>(null)
const driverAvatarError = ref<string | null>(null)
let driverAvatarSelectionToken = 0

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

watch(() => chatStore.currentUser?.driver_avatar_url, (value) => {
  driverAvatarPreviewUrl.value = chatStore.getLocalDriverAvatar() ?? value ?? null
  driverAvatarPreviewLoadFailed.value = false
})

void driveTracksStore.load()
</script>

<template>
  <div class="space-y-6 max-w-2xl">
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
</template>
