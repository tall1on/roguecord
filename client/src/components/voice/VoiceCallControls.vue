<script setup lang="ts">
import { ref } from 'vue'
import { ChevronUp, Headphones, HeadphoneOff, Mic, MicOff, MonitorUp, MonitorX, Music, PhoneOff, Video, VideoOff } from 'lucide-vue-next'
import { useSoundboardStore } from '../../stores/soundboard'
import { useVoiceControlStore } from '../../stores/voiceControl'
import { useWebRtcStore } from '../../stores/webrtc'
import { openSoundboard } from '../../ui/soundboard'
import { canShareScreen } from '../../utils/screenShare'

const rtc = useWebRtcStore()
const control = useVoiceControlStore()
const soundboard = useSoundboardStore()
const audioPanel = ref<HTMLElement>()
const screenPending = ref(false)

async function toggleScreen() {
  if (rtc.screenProducer) return rtc.stopScreenShare()
  screenPending.value = true
  try { await rtc.startScreenShare() } finally { screenPending.value = false }
}

async function toggleCamera() {
  if (rtc.cameraProducer) return rtc.stopCameraShare()
  // The camera orientation preview lives outside the fullscreen call.
  if (document.fullscreenElement) await document.exitFullscreen()
  await rtc.startCameraShare()
}

function showAudio(event: MouseEvent) {
  const panel = audioPanel.value
  if (!panel) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  panel.style.bottom = `${window.innerHeight - rect.top + 16}px`
  panel.style.left = `${Math.max(8, Math.min(rect.left - 100, window.innerWidth - 296))}px`
  if (panel.togglePopover()) void rtc.refreshAudioDevices()
}
</script>

<template>
  <div role="group" aria-label="Call controls" class="dock flex flex-wrap items-center justify-center gap-2 rounded-2xl border border-white/10 bg-zinc-900/95 p-2 shadow-xl">
    <div class="flex gap-px">
      <button :class="{ suppressed: control.isMicOff }" :aria-pressed="control.isMicOff" :aria-label="control.micLabel" :title="control.micLabel" @click="rtc.toggleMute()">
        <MicOff v-if="control.isMicOff" /><Mic v-else />
      </button>
      <button class="settings" title="Audio settings" aria-label="Audio settings" popovertarget="voice-audio" @click.prevent="showAudio"><ChevronUp :size="16" /></button>
    </div>
    <button :class="{ suppressed: rtc.isDeafened }" :aria-pressed="rtc.isDeafened" :title="rtc.isDeafened ? 'Undeafen' : 'Deafen'" :aria-label="rtc.isDeafened ? 'Undeafen' : 'Deafen'" @click="rtc.toggleDeafen()">
      <HeadphoneOff v-if="rtc.isDeafened" /><Headphones v-else />
    </button>
    <button v-if="rtc.canShareCamera" :disabled="rtc.cameraShareStarting" :aria-pressed="!!rtc.cameraProducer" :aria-label="rtc.cameraProducer ? 'Turn off camera' : 'Turn on camera'" :title="rtc.cameraProducer ? 'Turn off camera' : 'Turn on camera'" @click="toggleCamera">
      <Video v-if="rtc.cameraProducer" /><VideoOff v-else />
    </button>
    <button v-if="canShareScreen && rtc.canShareScreen" :disabled="screenPending" :aria-pressed="!!rtc.screenProducer" :aria-label="rtc.screenProducer ? 'Stop sharing screen' : 'Share screen'" :title="rtc.screenProducer ? 'Stop sharing screen' : 'Share screen'" @click="toggleScreen">
      <MonitorX v-if="rtc.screenProducer" /><MonitorUp v-else />
    </button>
    <button v-if="soundboard.canPlay" class="phone:hidden!" title="Soundboard" aria-label="Soundboard" aria-haspopup="dialog" @click="openSoundboard()"><Music /></button>
    <button class="leave" title="Disconnect" aria-label="Disconnect" @click="rtc.leaveVoiceChannel()"><PhoneOff /></button>
  </div>
  <div id="voice-audio" ref="audioPanel" popover class="fixed top-auto m-0 w-72 max-w-[calc(100vw-16px)] max-h-[65dvh] space-y-3 rounded-xl border border-white/10 bg-zinc-950 p-4 text-xs text-zinc-300 shadow-2xl">
    <label class="block">Microphone
      <select class="mt-1 w-full rounded-lg bg-zinc-900 p-2" :value="rtc.selectedInputDeviceId" @change="rtc.setInputDevice(($event.target as HTMLSelectElement).value)">
        <option value="default">System default</option>
        <option v-for="(d, i) in rtc.availableInputDevices" :key="d.deviceId" :value="d.deviceId">{{ d.label || `Microphone ${i + 1}` }}</option>
      </select>
    </label>
    <label class="block">Input volume <span class="float-right tabular-nums">{{ rtc.inputVolume }}%</span>
      <input type="range" max="200" class="mt-2 w-full accent-indigo-400" :value="rtc.inputVolume" @input="rtc.setInputVolume(($event.target as HTMLInputElement).valueAsNumber)" />
    </label>
    <label v-if="rtc.canSelectOutputDevice" class="block">Speakers
      <select class="mt-1 w-full rounded-lg bg-zinc-900 p-2" :value="rtc.selectedOutputDeviceId" @change="rtc.setOutputDevice(($event.target as HTMLSelectElement).value)">
        <option value="default">System default</option>
        <option v-for="(d, i) in rtc.availableOutputDevices" :key="d.deviceId" :value="d.deviceId">{{ d.label || `Output ${i + 1}` }}</option>
      </select>
    </label>
    <label class="block">Output volume <span class="float-right tabular-nums">{{ rtc.outputVolume }}%</span>
      <input type="range" class="mt-2 w-full accent-indigo-400" :value="rtc.outputVolume" @input="rtc.setOutputVolume(($event.target as HTMLInputElement).valueAsNumber)" />
    </label>
  </div>
</template>

<style scoped>
.dock { --size: clamp(36px, 13cqw, 44px); }
.dock button {
  display: grid; place-items: center; width: var(--size); height: var(--size);
  background: var(--color-zinc-800); color: var(--color-zinc-200);
}
:where(.dock) button { border-radius: 12px; }
button:not(.settings) svg { width: 20px; }
.dock div button:first-child { border-radius: 12px 0 0 12px; }
.dock .settings { width: 24px; border-radius: 0 12px 12px 0; }
.dock [aria-pressed=true] { background: var(--color-indigo-600); color: white; }
.dock .suppressed { color: var(--color-red-300); background: #ef44442b; }
.dock .leave { background: var(--color-red-600); color: white; width: calc(var(--size) + 10px); }
button:disabled { opacity: .5; }
button:enabled:hover { filter: brightness(1.3); }
</style>
