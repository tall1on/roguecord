<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { Camera, Check, RotateCw } from 'lucide-vue-next'
import { useWebRtcStore } from '../../stores/webrtc'

const webrtcStore = useWebRtcStore()
const previewVideo = ref<HTMLVideoElement | null>(null)

const syncPreviewVideo = () => {
  const element = previewVideo.value
  if (!element) return
  const stream = webrtcStore.cameraSharePreviewStream
  if (element.srcObject !== stream) element.srcObject = stream
  if (stream) void element.play().catch(() => {})
}

watch(
  () => [webrtcStore.cameraSharePreviewing, webrtcStore.cameraSharePreviewStream],
  async () => {
    await nextTick()
    syncPreviewVideo()
  },
  { immediate: true }
)
</script>

<template>
  <div
    v-if="webrtcStore.cameraSharePreviewing"
    class="fixed inset-0 z-50 flex flex-col bg-black/95"
    role="dialog"
    aria-modal="true"
    aria-label="Confirm camera orientation"
    @keydown.esc.stop.prevent="webrtcStore.cancelCameraRotation()"
  >
    <header class="flex shrink-0 items-center gap-3 border-b border-white/10 px-4 py-3">
      <Camera class="h-5 w-5 shrink-0 text-indigo-400" />
      <div class="min-w-0 flex-1">
        <h3 class="truncate font-bold text-white">Camera orientation</h3>
        <p class="text-xs text-zinc-400">Rotate until the picture looks upright, then confirm.</p>
      </div>
    </header>
    <div class="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black p-3">
      <video
        ref="previewVideo"
        autoplay
        muted
        playsinline
        class="max-h-full max-w-full bg-black object-contain"
      />
    </div>
    <footer class="flex shrink-0 flex-wrap items-center gap-2 border-t border-white/10 px-4 py-3">
      <button
        type="button"
        class="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-zinc-800"
        :aria-label="`Rotate camera 90 degrees, currently ${webrtcStore.cameraShareRotation} degrees`"
        @click="webrtcStore.rotateCamera()"
      >
        <RotateCw class="h-4 w-4" /> Rotate 90&deg; ({{ webrtcStore.cameraShareRotation }}&deg;)
      </button>
      <button
        type="button"
        class="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-indigo-500"
        @click="void webrtcStore.confirmCameraRotation()"
      >
        <Check class="h-4 w-4" /> Use this
      </button>
      <button
        type="button"
        class="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/10 px-4 text-sm font-semibold text-zinc-300 transition-colors hover:bg-zinc-800"
        @click="webrtcStore.cancelCameraRotation()"
      >
        Cancel
      </button>
    </footer>
  </div>
</template>
