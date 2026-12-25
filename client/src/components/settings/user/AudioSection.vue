<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { useWebRtcStore } from '../../../stores/webrtc'
import SoundboardVolume from '../../voice/SoundboardVolume.vue'

const webrtcStore = useWebRtcStore()
const VoiceControls = defineAsyncComponent(() => import('../../layout/modals/VoiceControls.vue'))
const voice = computed(() => webrtcStore.voiceSettings)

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
</script>

<template>
  <div class="space-y-6 max-w-2xl">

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

    <SoundboardVolume class="rounded-xl border border-white/5 bg-zinc-900 p-5 shadow-xs" />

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
</template>
