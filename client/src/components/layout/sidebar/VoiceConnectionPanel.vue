<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import { Activity, Camera, CameraOff, Car, LocateFixed, MonitorUp, PhoneOff, RotateCw, Volume2 } from 'lucide-vue-next'
import { useCallHostStore } from '../../../stores/callHost'
import { useDriveStore } from '../../../stores/drive'
import { useWebRtcStore } from '../../../stores/webrtc'
import { goToCall } from '../../../ui/navigation'
import { formatBinding } from '../../../utils/keybinds'
import { canShareScreen } from '../../../utils/screenShare'
import CallTools from '../../voice/CallTools.vue'

/** Shown while the member is in a call. */
defineProps<{ phoneLayout: boolean }>()
const emit = defineEmits<{ 'reopen-voice': [channelId: string] }>()

const callHost = useCallHostStore()
const webrtcStore = useWebRtcStore()
const driveStore = useDriveStore()
const CallDurationLabel = defineAsyncComponent(() => import('../../voice/CallDurationLabel.vue'))
const VoiceRoomAnalyticsModal = defineAsyncComponent(() => import('../../voice/VoiceRoomAnalyticsModal.vue'))
const showVoiceStats = ref(false)
const channelName = computed(() => callHost.channels.find(({ id }) => id === webrtcStore.activeVoiceChannelId)?.name || 'Voice Channel')
const showRoomAnalytics = ref(false)
const voiceStatsContainerRef = ref<HTMLElement | null>(null)

const openRoomAnalytics = () => {
  showVoiceStats.value = false
  showRoomAnalytics.value = true
  webrtcStore.requestRoomAnalytics()
}

const formattedBandwidth = computed(() => {
  const bandwidthKbps = webrtcStore.bandwidth
  if (bandwidthKbps > 1000) {
    return `${(bandwidthKbps / 1000).toFixed(2)} Mbps`
  }
  return `${bandwidthKbps} kbps`
})

const closeStatsFromOutside = (event: MouseEvent) => {
  if (showVoiceStats.value && !voiceStatsContainerRef.value?.contains(event.target as Node)) showVoiceStats.value = false
}
onMounted(() => document.addEventListener('click', closeStatsFromOutside))
onUnmounted(() => document.removeEventListener('click', closeStatsFromOutside))
</script>

<template>
  <div v-if="webrtcStore.activeVoiceChannelId" ref="voiceStatsContainerRef" class="relative shrink-0 min-w-0">
    <div class="h-[52px] bg-zinc-900/50 px-3 flex items-center shrink-0 border-t border-white/5 cursor-pointer hover:bg-zinc-900 transition-colors" @click="showVoiceStats = !showVoiceStats">
      <div class="flex items-center flex-1 min-w-0">
        <div class="mr-2" :class="{ 'text-green-400': webrtcStore.connectionQuality === 'good', 'text-yellow-400': webrtcStore.connectionQuality === 'warning', 'text-red-400': webrtcStore.connectionQuality === 'bad' }">
          <Volume2 class="w-5 h-5" />
        </div>
        <div class="flex-1 min-w-0">
          <div class="text-xs font-bold uppercase tracking-wider truncate" :class="{ 'text-green-400': webrtcStore.connectionQuality === 'good', 'text-yellow-400': webrtcStore.connectionQuality === 'warning', 'text-red-400': webrtcStore.connectionQuality === 'bad' }">{{ callHost.isViewed ? 'Voice Connected' : callHost.serverName }}</div>
          <div class="text-[11px] text-zinc-400 font-medium truncate mt-[1px] flex items-center gap-1.5">
            <button v-if="!callHost.isViewed" type="button" class="truncate hover:underline" :title="`Back to ${channelName} on ${callHost.serverName}`" @click.stop="goToCall()">{{ channelName }}</button>
            <span v-else class="truncate">{{ channelName }}</span>
            <CallDurationLabel
              v-if="webrtcStore.activeVoiceChannelId && webrtcStore.getCallStartedAt(webrtcStore.activeVoiceChannelId)"
              :channel-id="webrtcStore.activeVoiceChannelId!"
              class="shrink-0 text-[11px]"
            />
          </div>
        </div>
      </div>
      <button v-if="!webrtcStore.isDriveChannel && canShareScreen && webrtcStore.canShareScreen" class="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors" :class="webrtcStore.screenProducer ? 'text-green-400 hover:text-green-300' : 'text-zinc-400 hover:text-zinc-300'" :title="webrtcStore.screenProducer ? 'Stop sharing screen' : 'Share screen'" :aria-label="webrtcStore.screenProducer ? 'Stop sharing screen' : 'Share screen'" @click.stop="webrtcStore.screenProducer ? webrtcStore.stopScreenShare() : webrtcStore.startScreenShare()">
        <MonitorUp class="w-5 h-5" />
      </button>
      <button v-if="!webrtcStore.isDriveChannel && webrtcStore.canShareCamera" class="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors disabled:opacity-50" :disabled="webrtcStore.cameraShareStarting" :class="webrtcStore.cameraProducer ? 'text-green-400 hover:text-green-300' : 'text-zinc-400 hover:text-zinc-300'" :title="webrtcStore.cameraProducer ? 'Stop sharing camera' : 'Share camera'" :aria-label="webrtcStore.cameraProducer ? 'Stop sharing camera' : 'Share camera'" :aria-pressed="Boolean(webrtcStore.cameraProducer)" @click.stop="webrtcStore.cameraProducer ? webrtcStore.stopCameraShare() : webrtcStore.startCameraShare()">
        <CameraOff v-if="webrtcStore.cameraProducer" class="w-5 h-5" />
        <Camera v-else class="w-5 h-5" />
      </button>
      <button v-if="!webrtcStore.isDriveChannel && webrtcStore.cameraProducer" class="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors text-zinc-400 hover:text-zinc-300" title="Rotate camera 90 degrees" aria-label="Rotate shared camera 90 degrees" @click.stop="webrtcStore.rotateCamera()">
        <RotateCw class="w-4 h-4" />
      </button>
      <button v-else-if="webrtcStore.isDriveChannel" class="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors disabled:opacity-50" :disabled="!driveStore.joinedChannelId" :class="driveStore.isSharing ? 'text-green-400 hover:text-green-300' : 'text-zinc-400 hover:text-zinc-300'" :title="driveStore.isSharing ? 'Stop sharing GPS location' : 'Share GPS location'" :aria-label="driveStore.isSharing ? 'Stop sharing GPS location' : 'Share GPS location'" :aria-pressed="driveStore.isSharing" @click.stop="driveStore.isSharing ? driveStore.stopSharing() : driveStore.startSharing()">
        <LocateFixed class="w-5 h-5" />
      </button>
      <button class="w-7 h-7 shrink-0 flex items-center justify-center rounded-lg hover:bg-white/10 text-zinc-400 hover:text-red-400 transition-colors" title="Disconnect" @click.stop="webrtcStore.leaveVoiceChannel()">
        <PhoneOff class="w-4 h-4" />
      </button>
    </div>

    <button
      v-if="phoneLayout"
      class="w-full flex items-center justify-center gap-2 px-3 text-xs font-medium text-indigo-300 bg-zinc-900/50 hover:bg-zinc-800 transition-colors border-t border-white/5"
      @click="callHost.isViewed ? emit('reopen-voice', webrtcStore.activeVoiceChannelId) : goToCall()"
    >
      <component :is="webrtcStore.isDriveChannel ? Car : Volume2" class="w-4 h-4 shrink-0" />
      {{ webrtcStore.isDriveChannel ? 'Open Drive Together' : 'Open voice channel' }}
    </button>

    <div v-if="webrtcStore.micWarning" class="voice-error px-3 py-1 text-[11px] leading-4 text-amber-300 bg-amber-950/30 border-b border-amber-700/40" role="alert">{{ webrtcStore.micWarning }}</div>
    <div v-if="webrtcStore.usesTalkKey && !webrtcStore.isMuted && !webrtcStore.isDeafened" class="px-3 py-1 text-xs text-zinc-300">
      {{ webrtcStore.talking ? 'Talking' : `Hold ${formatBinding(webrtcStore.voiceSettings.key)} to talk` }}
    </div>
    <CallTools class="border-t border-white/5 bg-zinc-900/50 px-3 py-2" />
    <div v-if="webrtcStore.screenShareError" class="voice-error px-3 py-1 text-[11px] leading-4 text-amber-300 bg-amber-950/30 border-b border-amber-700/40" role="alert">{{ webrtcStore.screenShareError }}</div>
    <div v-if="!webrtcStore.isDriveChannel && webrtcStore.cameraShareError" class="voice-error px-3 py-1 text-[11px] leading-4 text-amber-300 bg-amber-950/30 border-b border-amber-700/40" role="alert">{{ webrtcStore.cameraShareError }}</div>
    <div v-if="webrtcStore.isDriveChannel && driveStore.locationError" class="voice-error px-3 py-1 text-[11px] leading-4 text-amber-300 bg-amber-950/30 border-b border-amber-700/40" role="alert">{{ driveStore.locationError }}</div>

    <div v-if="showVoiceStats" class="voice-stats absolute bottom-[56px] left-2 w-64 bg-zinc-950 rounded-xl shadow-2xl border border-white/10 p-4 z-50">
      <div class="flex justify-between items-center mb-3">
        <h3 class="text-xs font-bold text-zinc-300 uppercase tracking-widest">Voice Connection</h3>
        <div class="text-[10px] font-bold px-2 py-0.5 rounded-full" :class="{ 'bg-green-500/10 text-green-400 border border-green-500/20': webrtcStore.connectionQuality === 'good', 'bg-yellow-500/10 text-yellow-400 border border-yellow-500/20': webrtcStore.connectionQuality === 'warning', 'bg-red-500/10 text-red-400 border border-red-500/20': webrtcStore.connectionQuality === 'bad' }">{{ webrtcStore.ping }} ms</div>
      </div>

      <div class="space-y-4">
        <div>
          <div class="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider mb-1.5 flex justify-between"><span>Ping History</span></div>
          <div class="h-10 flex items-end gap-[2px] bg-zinc-900 border border-white/5 p-1 rounded-lg">
            <div v-for="(p, i) in webrtcStore.pingHistory" :key="i" class="flex-1 rounded-xs min-w-[2px]" :style="{ height: `${Math.min(100, Math.max(5, (p / 300) * 100))}%` }" :class="{ 'bg-green-500': p < 100, 'bg-yellow-500': p >= 100 && p < 250, 'bg-red-500': p >= 250 }"></div>
          </div>
        </div>

        <div>
          <div class="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider mb-1 flex justify-between">
            <span>Bandwidth</span>
            <span class="text-zinc-300">{{ formattedBandwidth }}</span>
          </div>
        </div>

        <button
          type="button"
          class="flex w-full items-center justify-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
          @click.stop="openRoomAnalytics"
        >
          <Activity class="w-3.5 h-3.5" />
          Full Room Analytics
        </button>
      </div>
    </div>
    <VoiceRoomAnalyticsModal
      v-if="showRoomAnalytics"
      v-model:visible="showRoomAnalytics"
      :channel-id="webrtcStore.activeVoiceChannelId"
      :channel-name="channelName"
    />
  </div>
</template>

<style scoped src="./phoneSidebar.css"></style>
