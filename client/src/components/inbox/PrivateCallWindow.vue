<script setup lang="ts">
import { Headphones, HeadphoneOff, Loader2, LockKeyhole, Maximize2, Mic, MicOff, Minimize2, MonitorUp, MonitorX, Phone, PhoneOff, Video, VideoOff, Volume2 } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useCallTimer } from '../../composables/useCallTimer'
import { usePrivateCallStore } from '../../stores/privateCall'
import { useWebRtcStore } from '../../stores/webrtc'
import { goToConversation } from '../../ui/navigation'
import { formatCallTime } from '../../utils/inboxRelays'
import { canShareScreen } from '../../utils/screenShare'
import CallVideo from './CallVideo.vue'
import InboxAvatar from './InboxAvatar.vue'

defineEmits<{ close: [] }>()
const calls = usePrivateCallStore()
const rtc = useWebRtcStore()
const { now } = useCallTimer()
const box = ref<HTMLElement>()
const isLarge = ref(false)

const phase = computed(() => calls.call?.phase)
const isRunning = computed(() => phase.value === 'connecting' || phase.value === 'active' || phase.value === 'lost')
const status = computed(() => {
  const { call } = calls
  if (!call) return ''
  switch (call.phase) {
    case 'incoming': return call.video ? 'calls you, with video' : 'calls you'
    case 'calling': return 'Calling…'
    case 'connecting': return 'Connecting…'
    case 'lost': return 'Connection lost. Trying again…'
    default: return call.started ? formatCallTime(now.value - call.started) : ''
  }
})
const pictures = computed(() => (['screen', 'camera'] as const).flatMap((source) => {
  const stream = calls.remote.get(source)
  return stream ? [{ source, stream }] : []
}))
const isMicOff = computed(() => rtc.isMuted || rtc.isDeafened)
const micLabel = computed(() => rtc.isDeafened ? 'Undeafen and stay muted' : rtc.isMuted ? 'Unmute' : 'Mute')
onMounted(() => box.value?.showPopover())
</script>

<template>
  <section
    v-if="calls.call"
    ref="box"
    popover="manual"
    class="call m-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900 p-0 text-sm text-zinc-100 shadow-2xl"
    :class="isLarge && pictures.length ? 'inset-3 h-auto max-h-none w-auto max-w-none' : ['bottom-auto left-auto right-4 top-18 phone:inset-x-2 phone:top-16 phone:w-auto', pictures.length ? 'w-[30rem]' : 'w-80']"
    role="region"
    :aria-label="`Private call with ${calls.name}`"
  >
    <header class="flex items-center gap-3 p-3">
      <InboxAvatar :name="calls.name" />
      <button type="button" class="min-w-0 flex-1 text-left" title="Open the conversation" @click="goToConversation(calls.thread)">
        <strong class="block truncate">{{ calls.name }}</strong>
        <span class="flex items-center gap-1.5 text-xs text-zinc-400" role="status"><LockKeyhole v-if="phase === 'active'" class="h-3 w-3 text-indigo-300" role="img" aria-label="End-to-end encrypted" />{{ status }}</span>
      </button>
      <Loader2 v-if="phase === 'connecting' || phase === 'lost'" class="h-4 w-4 animate-spin text-zinc-400" />
      <button v-if="pictures.length" type="button" class="rounded-lg p-2 text-zinc-400 hover:bg-white/5 hover:text-white" :aria-label="isLarge ? 'Make smaller' : 'Make larger'" :title="isLarge ? 'Make smaller' : 'Make larger'" @click="isLarge = !isLarge"><component :is="isLarge ? Minimize2 : Maximize2" class="h-4 w-4" /></button>
    </header>
    <div v-if="pictures.length || calls.local.has('camera')" class="relative flex min-h-0 flex-1 gap-2 bg-black" :class="{ 'phone:flex-col': pictures.length > 1 }">
      <CallVideo v-for="picture in pictures" :key="picture.source" :stream="picture.stream" :label="picture.source === 'screen' ? `Screen of ${calls.name}` : `Camera of ${calls.name}`" class="min-h-0 min-w-0 flex-1" :class="{ 'max-h-72': !isLarge }" />
      <CallVideo v-if="calls.local.has('camera')" :stream="calls.local.get('camera')!" label="Your camera" class="mirrored rounded-lg" :class="pictures.length ? 'absolute bottom-2 right-2 w-24 border border-white/20' : 'max-h-48 w-full'" />
    </div>
    <p v-if="calls.local.has('screen')" class="px-3 pt-2 text-xs text-indigo-300">You share your screen{{ calls.local.has('sound') ? ' with sound' : '' }}.</p>
    <p v-if="calls.warning" role="alert" class="px-3 pt-2 text-xs text-amber-300">{{ calls.warning }}</p>

    <div v-if="phase === 'incoming'" class="flex flex-wrap gap-2 p-3">
      <p v-if="rtc.activeVoiceChannelId" class="w-full text-xs text-zinc-400">If you answer, you leave the voice channel.</p>
      <button type="button" class="flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-700 px-3 py-2.5 font-semibold text-white hover:bg-emerald-600" @click="calls.accept()"><Phone class="h-4 w-4" /> Answer</button>
      <button v-if="calls.call.video" type="button" class="rounded-lg bg-emerald-700 px-3 py-2.5 text-white hover:bg-emerald-600" title="Answer with camera" aria-label="Answer with camera" @click="calls.accept(true)"><Video class="h-4 w-4" /></button>
      <button type="button" class="flex flex-1 items-center justify-center gap-2 rounded-lg bg-red-600 px-3 py-2.5 font-semibold text-white hover:bg-red-500" @click="calls.decline()"><PhoneOff class="h-4 w-4" /> Decline</button>
    </div>
    <div v-else class="flex flex-wrap items-center justify-center gap-2 p-3" role="group" aria-label="Call controls">
      <template v-if="isRunning">
        <button type="button" class="control" :class="{ off: isMicOff }" :aria-label="micLabel" :title="micLabel" @click="rtc.toggleMute()"><component :is="isMicOff ? MicOff : Mic" /></button>
        <button type="button" class="control" :class="{ off: rtc.isDeafened }" :aria-label="rtc.isDeafened ? 'Undeafen' : 'Deafen'" :title="rtc.isDeafened ? 'Undeafen' : 'Deafen'" @click="rtc.toggleDeafen()"><component :is="rtc.isDeafened ? HeadphoneOff : Headphones" /></button>
        <button type="button" class="control" :disabled="calls.starting" :aria-pressed="calls.local.has('camera')" :aria-label="calls.local.has('camera') ? 'Turn off camera' : 'Turn on camera'" :title="calls.local.has('camera') ? 'Turn off camera' : 'Turn on camera'" @click="calls.toggleCamera()"><component :is="calls.local.has('camera') ? Video : VideoOff" /></button>
        <button v-if="canShareScreen" type="button" class="control" :disabled="calls.starting" :aria-pressed="calls.local.has('screen')" :aria-label="calls.local.has('screen') ? 'Stop sharing screen' : 'Share screen'" :title="calls.local.has('screen') ? 'Stop sharing screen' : 'Share screen'" @click="calls.toggleScreen()"><component :is="calls.local.has('screen') ? MonitorX : MonitorUp" /></button>
      </template>
      <button type="button" class="control leave" :aria-label="phase === 'calling' ? 'Cancel call' : 'Hang up'" :title="phase === 'calling' ? 'Cancel call' : 'Hang up'" @click="calls.hangUp()"><PhoneOff /></button>
      <label v-if="isRunning" class="flex w-full items-center gap-2 text-xs text-zinc-400"><Volume2 class="h-4 w-4 shrink-0" /><span class="sr-only">Volume of {{ calls.name }}</span><input v-model.number="calls.volume" type="range" min="0" max="1" step="0.05" class="w-full accent-indigo-500" /></label>
    </div>
  </section>
</template>

<style scoped>
.call:popover-open { display: flex; }
.mirrored { transform: scaleX(-1); }
.control {
  display: grid;
  width: 2.75rem;
  height: 2.75rem;
  place-items: center;
  border-radius: 0.75rem;
  background: var(--color-zinc-800);
  color: var(--color-zinc-200);
}
.control:hover { background: var(--color-zinc-700); }
.control:disabled { opacity: 0.5; }
.control[aria-pressed="true"] { background: var(--color-indigo-600); color: white; }
.control.off { color: var(--color-red-400); }
.control.leave { background: var(--color-red-600); color: white; }
.control.leave:hover { background: var(--color-red-500); }
.control :deep(svg) { width: 1.2rem; height: 1.2rem; }
</style>
