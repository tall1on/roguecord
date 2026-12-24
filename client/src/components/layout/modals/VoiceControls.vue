<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue'
import { useWebRtcStore } from '../../../stores/webrtc'
import { preset, profiles, type Profile } from '../../../audio/voiceSettings'
import type { Meter } from '../../../audio/AudioProcessingPipeline'

const store = useWebRtcStore()
const voice = store.voiceSettings
const descriptions = {
  Natural: 'Gentle filtering for headphones in a quiet room.',
  Balanced: 'Everyday voice with echo control and light CPU use.',
  'Noisy room': 'Stronger background cleanup for fans and keyboards.',
  Studio: 'Direct microphone track. No app gain, filtering or echo cancellation. Use headphones.'
}
function selectProfile(profile: Profile) {
  if (profile === 'Studio' && voice.mode === 'Voice activity') voice.mode = 'Open'
  Object.assign(voice, preset(profile))
}

const testing = ref(false)
const warning = ref('')
const testMeter = shallowRef<Meter | null>(null)
const meter = computed(() => testing.value ? testMeter.value : store.micMeter)
const clips = ref<Record<string, string>>({})
const player = new Audio()
let capture: AbortController | undefined
let recorders: MediaRecorder[] = []
let timeout: number | undefined

function stop() {
  window.clearTimeout(timeout)
  for (const r of recorders) if (r.state !== 'inactive') r.stop()
  recorders = []
  capture?.abort()
  testing.value = false
  testMeter.value = null
}
function clear() {
  stop()
  capture = undefined
  player.pause()
  player.removeAttribute('src')
  Object.values(clips.value).forEach(url => URL.revokeObjectURL(url))
  clips.value = {}
  warning.value = ''
}
watch([() => store.activeVoiceChannelId, () => store.selectedInputDeviceId, () => store.inputVolume, voice], clear)
onBeforeUnmount(clear)
onDeactivated(clear)

async function record() {
  clear()
  const session = capture = new AbortController()
  testing.value = true
  try {
    const { openMicrophone } = await import('../../../audio/AudioProcessingPipeline')
    const mic = await openMicrophone(store.selectedInputDeviceId, { ...voice }, store.inputVolume,
      value => { if (!session.signal.aborted) testMeter.value = value },
      message => { if (!session.signal.aborted) warning.value = message }, session.signal)
    if (session.signal.aborted) return
    void store.refreshAudioDevices()
    const sources: Record<string, MediaStream> = { Original: mic.input }
    if (mic.output !== mic.input) sources.Processed = mic.output
    for (const [label, stream] of Object.entries(sources)) {
      const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 384000 })
      recorders.push(recorder)
      recorder.ondataavailable = ({ data }) => {
        if (capture === session && data.size) clips.value[label] = URL.createObjectURL(data)
      }
      recorder.start()
    }
    timeout = window.setTimeout(stop, 8000)
  } catch {
    if (session.signal.aborted) return
    clear()
    warning.value = 'Test failed. Check microphone permissions, device selection and recording support.'
  }
}
async function play(url: string) {
  player.pause()
  player.src = url
  player.volume = store.outputVolume / 100
  try {
    if (store.canSelectOutputDevice) await player.setSinkId(store.selectedOutputDeviceId === 'default' ? '' : store.selectedOutputDeviceId)
    if (Object.values(clips.value).includes(url)) await player.play()
  } catch { warning.value = 'Playback failed. Check your output device.' }
}
</script>

<template>
  <section class="space-y-4 text-sm text-zinc-300">
    <h3 class="font-bold uppercase tracking-wider">Voice profile</h3>
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-1 rounded-lg bg-zinc-950 p-1">
      <button v-for="(_, name) in profiles" :key="name" :aria-pressed="voice.profile === name"
        class="rounded-md px-2 py-2 text-xs hover:text-white aria-pressed:bg-indigo-600 aria-pressed:text-white"
        @click="selectProfile(name)">{{ name }}</button>
    </div>
    <p class="text-xs text-zinc-400">{{ descriptions[voice.profile] }}</p>
    <label v-if="voice.profile !== 'Studio'" class="flex items-center justify-between">Noise suppression
      <select v-model="voice.engine" class="rounded-lg bg-zinc-950 p-2">
        <option>Off</option><option>RNNoise</option><option value="DeepFilterNet">DeepFilterNet 3</option>
      </select>
    </label>
    <p v-if="voice.engine === 'DeepFilterNet'" class="text-xs text-zinc-400">Runs locally. Uses more CPU and adds latency compared with RNNoise.</p>
    <label class="flex items-center justify-between">Input mode
      <select v-model="voice.mode" class="rounded-lg bg-zinc-950 p-2">
        <option>Open</option><option v-if="voice.profile !== 'Studio'">Voice activity</option><option>Push to talk</option>
      </select>
    </label>
    <label v-if="voice.mode === 'Push to talk'" class="flex items-center justify-between gap-3 text-xs">
      Hold while RogueCord is focused, outside text fields. {{ store.talking ? 'Talking' : '' }}
      <select v-model="voice.key" aria-label="Talk key" class="rounded bg-zinc-950 p-2">
        <option v-for="key in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'" :key="key" :value="'Key' + key">{{ key }}</option>
        <option>Space</option><option value="ControlRight">Right Ctrl</option><option value="AltRight">Right Alt</option>
      </select>
    </label>
    <div class="space-y-3 rounded-lg bg-zinc-950 p-3 font-mono text-xs">
      <div v-for="key in (['input','output'] as const)" :key="key" class="flex items-center gap-3">
        <span class="w-12 uppercase">{{ key }}</span>
        <div class="meter h-2 flex-1 bg-zinc-800">
          <div class="h-full bg-indigo-400" :class="{ 'bg-amber-400': (meter?.[key] ?? -100) > -6 }"
            :style="{ width: `${Math.min(100, Math.max(0, ((meter?.[key] ?? -60) + 60) / 0.6))}%` }" />
        </div>
        <span class="w-20 text-right">{{ meter ? Math.round(meter[key]) : '--' }} dBFS</span>
      </div>
      <div v-if="meter" class="flex flex-wrap gap-3 text-zinc-400">
        <span :class="{ 'text-red-400': meter.peak >= -0.1 }">Peak {{ Math.round(meter.peak) }} dBFS</span>
        <template v-if="voice.profile !== 'Studio' && (voice.gate || voice.mode === 'Voice activity')">
          <span>Floor {{ Math.round(meter.floor) }}</span><span>Threshold {{ Math.round(meter.threshold) }}</span>
          <span>{{ meter.open ? 'Open' : 'Closed' }}</span>
        </template>
      </div>
    </div>
    <div v-if="!store.activeVoiceChannelId" class="flex flex-wrap items-center gap-3 text-xs">
      <button class="rounded bg-indigo-600 px-3 py-2 text-white" @click="testing ? stop() : record()">{{ testing ? 'Stop test' : 'Record 8s locally' }}</button>
      <button v-for="(url, label) in clips" :key="label" @click="play(url)">Play {{ label }}</button>
      <button v-if="Object.keys(clips).length" @click="clear">Discard</button>
    </div>
    <p v-else class="text-xs text-zinc-400">Leave the call to test and compare recordings privately.</p>
    <p v-if="warning || (store.activeVoiceChannelId && store.micWarning)" role="alert" class="text-amber-300">
      {{ warning || store.micWarning }}
      <button v-if="store.activeVoiceChannelId" class="underline" @click="store.refreshActiveLocalAudio">Retry</button>
    </p>
  </section>
</template>

<style scoped>
.meter { mask-image: repeating-linear-gradient(to right, black 0 6px, transparent 6px 8px); }
</style>
