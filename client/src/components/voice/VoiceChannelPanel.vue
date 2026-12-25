<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Ellipsis, Expand, GalleryHorizontal, HeadphoneOff, LayoutGrid, Maximize, MicOff,
  Minimize, PictureInPicture2, Shrink, Users, Video, Volume2, VolumeX
} from 'lucide-vue-next'
import { useWebRtcStore } from '../../stores/webrtc'
import { useChatStore } from '../../stores/chat'
import { useVoiceControlStore } from '../../stores/voiceControl'
import { computeVoiceGridLayout } from '../../utils/voiceGridLayout'
import { CAMERA_STREAM_FPS_OPTIONS } from '../../utils/driveCamera'
import { getScreenResolutionOptionsForSource, SCREEN_STREAM_FPS_OPTIONS } from '../../utils/screenShare'
import AppAvatar from '../common/AppAvatar.vue'
import PhoneBackButton from '../layout/PhoneBackButton.vue'
import CallDurationLabel from './CallDurationLabel.vue'
import MediaStreamVideo from './MediaStreamVideo.vue'
import CallTools from './CallTools.vue'
import VoiceCallControls from './VoiceCallControls.vue'

const props = defineProps<{ channelId: string; channelName: string }>()
const rtc = useWebRtcStore()
const chat = useChatStore()
const joined = computed(() => rtc.activeVoiceChannelId === props.channelId)
const voiceControl = useVoiceControlStore()
const canConnect = computed(() => voiceControl.canJoin(props.channelId))
const filterKey = 'roguecord.voice.hide-members-without-screenshare'
const videoOnly = ref(localStorage.getItem(filterKey) === 'true')
watch(videoOnly, value => localStorage.setItem(filterKey, String(value)))

type Participant = { id: string; username: string; avatar_url?: string; isMuted?: boolean; isDeafened?: boolean; isServerMuted?: boolean; isServerDeafened?: boolean }
type Tile = { key: string; user: Participant; kind: 'screen' | 'camera' | 'avatar'; stream?: MediaStream; self: boolean }
const participants = computed<Participant[]>(() => rtc.channelParticipants.get(props.channelId) ?? [])
const tiles = computed(() => {
  const result: Tile[] = []
  for (const user of participants.value) {
    const self = user.id === chat.currentUser?.id
    const screen = joined.value && rtc.userScreenStreams.get(user.id)
    const camera = joined.value && rtc.userCameraStreams.get(user.id)
    if (screen) result.push({ key: `${user.id}:screen`, kind: 'screen', user, self, stream: screen })
    if (camera) result.push({ key: `${user.id}:camera`, kind: 'camera', user, self, stream: camera })
    if (!camera && !screen && !videoOnly.value) result.push({ key: `${user.id}:avatar`, kind: 'avatar', user, self })
  }
  return result
})

const panel = ref<HTMLElement>()
const area = ref<HTMLElement>()
const bounds = ref({ width: 0, height: 0 })
const layout = computed(() => computeVoiceGridLayout(tiles.value.length, bounds.value.width, bounds.value.height))
const focusKey = ref('')
const hideStrip = ref(false)
const showStrip = computed(() => focusKey.value && tiles.value.length > 1 && !hideStrip.value)
const fullscreen = ref(false)
const fullscreenKey = ref('')
const canFullscreen = document.fullscreenEnabled
const canPopOut = document.pictureInPictureEnabled
const error = ref('')
const menu = ref<HTMLElement>()
const menuKey = ref('')
const selection = computed(() => tiles.value.find(t => t.key === menuKey.value))
const selectedId = computed(() => selection.value?.user.id ?? '')
const screenResolutions = computed(() => getScreenResolutionOptionsForSource(
  rtc.getScreenNativeResolution(selectedId.value)?.height || Math.floor(window.screen.height * window.devicePixelRatio)
))

watch(tiles, current => {
  if (!current.some(t => t.key === focusKey.value)) focusKey.value = ''
  if (!selection.value) menu.value?.hidePopover()
})
watch(focusKey, key => { if (!key) hideStrip.value = false })

function toggleFocus(tile: Tile) {
  focusKey.value = focusKey.value === tile.key ? '' : tile.key
}

function openMenu(event: MouseEvent, tile: Tile) {
  const el = menu.value
  if (!el) return
  menuKey.value = tile.key
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  el.style.left = `${Math.max(8, Math.min(event.clientX || rect.left, window.innerWidth - 248))}px`
  el.style.top = `${Math.max(8, Math.min(event.clientY || rect.bottom, window.innerHeight - 306))}px`
  el.showPopover()
}

function syncFullscreen() {
  fullscreen.value = document.fullscreenElement === panel.value
  fullscreenKey.value = document.fullscreenElement?.getAttribute('data-tile') ?? ''
}
async function toggleVideoFullscreen(event: MouseEvent) {
  const tile = (event.currentTarget as HTMLElement).closest('article')
  if (!tile) return
  error.value = ''
  try {
    if (document.fullscreenElement === tile) await document.exitFullscreen()
    else await tile.requestFullscreen()
  } catch { error.value = 'Video fullscreen is unavailable.' }
}
async function toggleFullscreen() {
  error.value = ''
  try {
    if (fullscreen.value) await document.exitFullscreen()
    else await panel.value?.requestFullscreen()
  } catch { error.value = 'Fullscreen is unavailable.' }
}

async function popOut(event: MouseEvent) {
  const video = (event.currentTarget as HTMLElement).closest('article')?.querySelector('video')
  if (!video) return
  error.value = ''
  try {
    if (document.pictureInPictureElement === video) await document.exitPictureInPicture()
    else await video.requestPictureInPicture()
  } catch { error.value = 'Picture-in-picture is unavailable for this video.' }
}

function onEscape(event: KeyboardEvent) {
  if (event.key === 'Escape' && !document.fullscreenElement && !document.querySelector(':popover-open, dialog[open]')) focusKey.value = ''
}

let observer: ResizeObserver
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (entry) bounds.value = { width: entry.contentRect.width, height: entry.contentRect.height }
  })
  if (area.value) observer.observe(area.value)
  document.addEventListener('fullscreenchange', syncFullscreen)
  document.addEventListener('keydown', onEscape)
})
onBeforeUnmount(() => {
  observer.disconnect()
  document.removeEventListener('fullscreenchange', syncFullscreen)
  document.removeEventListener('keydown', onEscape)
})
</script>

<template>
  <section ref="panel" class="@container flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950 text-zinc-300">
    <header class="flex h-14 shrink-0 items-center gap-2 border-b border-white/5 px-3 @lg:px-6">
      <PhoneBackButton v-if="!fullscreen" />
      <Volume2 class="shrink-0 text-zinc-400" :size="20" />
      <h2 class="truncate font-bold text-white">{{ channelName }}</h2>
      <CallDurationLabel :channel-id="channelId" class="hidden @md:inline" />
      <span class="ml-auto flex items-center gap-1 pr-1 text-xs tabular-nums text-zinc-400" title="Participants"><Users :size="15" />{{ participants.length }}</span>
      <button v-if="focusKey" class="tool" title="Back to grid" aria-label="Back to grid" @click="focusKey = ''"><LayoutGrid /></button>
      <button v-if="focusKey && tiles.length > 1" class="tool" title="Show participants" aria-label="Show participants" :aria-pressed="!hideStrip" @click="hideStrip = !hideStrip"><GalleryHorizontal /></button>
      <button class="tool" :aria-pressed="videoOnly" title="Show only cameras and screen shares" aria-label="Video only" @click="videoOnly = !videoOnly">
        <Video /><span class="hidden @xl:inline">Video only</span>
      </button>
      <button v-if="canFullscreen" class="tool" :title="fullscreen ? 'Exit fullscreen' : 'Fullscreen'" :aria-label="fullscreen ? 'Exit fullscreen' : 'Fullscreen'" @click="toggleFullscreen">
        <Minimize v-if="fullscreen" /><Maximize v-else />
      </button>
    </header>

    <main class="flex min-h-0 flex-1 flex-col bg-radial-[at_50%_0%] from-zinc-900/40 to-zinc-950 p-3 @lg:p-5">
      <div ref="area" class="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden" :style="{ '--strip': showStrip ? `${Math.min(126, bounds.height * .25)}px` : '0px' }">
        <div v-if="tiles.length" class="flex" :class="focusKey ? 'filmstrip' : 'flex-none flex-wrap justify-center'"
          :style="focusKey ? undefined : { width: `${layout.gridWidth + .5}px`, gap: `${layout.gap}px` }">
          <article v-for="tile in tiles" :key="tile.key" :data-tile="tile.key" v-show="!focusKey || focusKey === tile.key || showStrip"
            class="tile group flex shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-zinc-900 shadow-lg"
            :class="{ featured: focusKey === tile.key, speaking: rtc.isUserSpeaking(tile.user.id) }"
            :style="focusKey ? undefined : { width: `${layout.tileWidth}px`, height: `${layout.tileHeight}px` }"
            @contextmenu.prevent="openMenu($event, tile)">
            <MediaStreamVideo v-if="tile.stream" :stream="tile.stream" class="h-full w-full bg-black object-contain" />
            <AppAvatar v-else :src="tile.user.avatar_url" :fallback="tile.user.username" wrapper-class="avatar grid place-items-center rounded-full bg-zinc-800 font-bold text-zinc-400" image-class="h-full w-full rounded-full object-cover" />
            <button class="absolute inset-0 rounded-[inherit] focus-visible:-outline-offset-4" :aria-pressed="focusKey === tile.key"
              :aria-label="`Focus ${tile.user.username} ${tile.kind}`" @click="fullscreenKey === tile.key ? toggleVideoFullscreen($event) : toggleFocus(tile)" />
            <div class="name pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-lg bg-zinc-950/85 px-2 py-1 text-xs font-medium text-white">
              <span v-if="tile.kind === 'screen'" class="rounded bg-red-600 px-1 text-[10px] font-bold">LIVE</span>
              <span class="truncate">{{ tile.user.username }}{{ tile.self ? ' (You)' : '' }}</span>
              <VolumeX v-if="!tile.self && rtc.isVoiceParticipantMuted(tile.user.id)" aria-label="Muted locally" />
              <HeadphoneOff v-else-if="tile.user.isServerDeafened" class="text-amber-400" aria-label="Deafened by a moderator" />
              <MicOff v-else-if="tile.user.isServerMuted" class="text-amber-400" aria-label="Muted by a moderator" />
              <HeadphoneOff v-else-if="tile.self ? rtc.isDeafened : tile.user.isDeafened" aria-label="Deafened" />
              <MicOff v-else-if="tile.self ? rtc.isMuted : tile.user.isMuted" aria-label="Muted" />
            </div>
            <div v-if="tile.kind === 'screen' && !tile.self" class="stream-audio absolute bottom-2 right-2 flex items-center rounded-lg bg-zinc-950/85 pr-2 text-white">
              <button class="tool" :aria-label="rtc.isScreenStreamMuted(tile.user.id) ? 'Unmute stream' : 'Mute stream'"
                @click="rtc.setScreenStreamMuted(tile.user.id, !rtc.isScreenStreamMuted(tile.user.id))">
                <VolumeX v-if="rtc.isScreenStreamMuted(tile.user.id)" /><Volume2 v-else />
              </button>
              <input type="range" aria-label="Stream volume" class="w-24 accent-indigo-400" :value="100 * rtc.getScreenStreamVolume(tile.user.id)"
                @input="rtc.setScreenStreamVolume(tile.user.id, ($event.target as HTMLInputElement).valueAsNumber / 100)" />
            </div>
            <div class="actions absolute right-2 top-2 flex gap-1 rounded-lg bg-zinc-950/85 text-white">
              <button v-if="tile.stream && canPopOut" class="tool pip" title="Picture-in-picture" aria-label="Picture-in-picture" @click="popOut"><PictureInPicture2 /></button>
              <button v-if="tile.stream && canFullscreen" class="tool" :title="fullscreenKey === tile.key ? 'Exit video fullscreen' : 'Fullscreen video'"
                :aria-label="fullscreenKey === tile.key ? 'Exit video fullscreen' : 'Fullscreen video'" @click="toggleVideoFullscreen">
                <Minimize v-if="fullscreenKey === tile.key" /><Maximize v-else />
              </button>
              <button class="tool" :aria-label="`Options for ${tile.user.username} ${tile.kind}`" title="More options" @click="openMenu($event, tile)"><Ellipsis /></button>
            </div>
          </article>
        </div>
        <div v-else class="text-center text-sm text-zinc-400">
          <template v-if="participants.length && videoOnly">No cameras or screen shares are live.
            <button class="mx-auto mt-2 block font-medium text-indigo-300 hover:underline" @click="videoOnly = false">Show everyone</button>
          </template>
          <template v-else>No one is in this voice channel.</template>
        </div>
      </div>
    </main>
    <footer class="flex shrink-0 flex-col items-center gap-2 px-2 pb-3 @lg:pb-5">
      <p v-if="error || (joined && (rtc.screenShareError || rtc.cameraShareError || rtc.micWarning))" role="alert" class="text-center text-xs text-amber-300">{{ error || rtc.screenShareError || rtc.cameraShareError || rtc.micWarning }}</p>
      <CallTools v-if="joined" class="hidden w-full phone:flex" />
      <VoiceCallControls v-if="joined" />
      <button v-else class="rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white enabled:hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50" :disabled="!canConnect" @click="rtc.joinVoiceChannel(channelId)">{{ canConnect ? 'Join voice' : 'You cannot join this channel' }}</button>
    </footer>

    <div ref="menu" popover class="tile-menu fixed m-0 max-h-[calc(100dvh-16px)] w-60 max-w-[calc(100vw-16px)] space-y-3 rounded-xl border border-white/10 bg-zinc-950 p-3 text-sm text-zinc-300 shadow-2xl">
      <template v-if="selection">
        <p class="truncate font-semibold text-white">{{ selection.user.username }}</p>
        <button class="flex w-full items-center gap-2 rounded-lg bg-zinc-900 p-2 hover:bg-zinc-800" @click="toggleFocus(selection); menu?.hidePopover()">
          <template v-if="focusKey === selection.key"><Shrink :size="16" /> Back to grid</template>
          <template v-else><Expand :size="16" /> Focus</template>
        </button>
        <template v-if="!selection.self && joined">
          <div v-for="source in (selection.kind === 'screen' ? ['Stream', 'User'] : ['User'])" :key="source">
            <button class="flex w-full items-center gap-2 hover:text-white" :aria-pressed="source === 'Stream' ? rtc.isScreenStreamMuted(selectedId) : rtc.isVoiceParticipantMuted(selectedId)"
              @click="source === 'Stream' ? rtc.setScreenStreamMuted(selectedId, !rtc.isScreenStreamMuted(selectedId)) : rtc.setVoiceParticipantMuted(selectedId, !rtc.isVoiceParticipantMuted(selectedId))">
              <VolumeX v-if="source === 'Stream' ? rtc.isScreenStreamMuted(selectedId) : rtc.isVoiceParticipantMuted(selectedId)" :size="16" class="text-red-400" /><Volume2 v-else :size="16" /> Mute {{ source.toLowerCase() }}
            </button>
            <label class="mt-2 flex items-center justify-between text-xs">{{ source }} volume
              <span>{{ Math.round(100 * (source === 'Stream' ? rtc.getScreenStreamVolume(selectedId) : rtc.getVoiceParticipantVolume(selectedId))) }}%</span>
              <input type="range" class="order-1 w-20 accent-indigo-400" :max="source === 'Stream' ? 100 : 200"
                :value="100 * (source === 'Stream' ? rtc.getScreenStreamVolume(selectedId) : rtc.getVoiceParticipantVolume(selectedId))"
                @input="(source === 'Stream' ? rtc.setScreenStreamVolume : rtc.setVoiceParticipantVolume)(selectedId, ($event.target as HTMLInputElement).valueAsNumber / 100)" />
            </label>
          </div>
        </template>
        <template v-else-if="selection.kind === 'screen'">
          <label>FPS<select :value="rtc.getScreenStreamFps(selectedId)" @change="rtc.setScreenStreamFps(selectedId, SCREEN_STREAM_FPS_OPTIONS[($event.target as HTMLSelectElement).selectedIndex].value)">
            <option v-for="o in SCREEN_STREAM_FPS_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select></label>
          <label>Resolution<select :value="rtc.getScreenStreamResolution(selectedId)" @change="rtc.setScreenStreamResolution(selectedId, screenResolutions[($event.target as HTMLSelectElement).selectedIndex].value)">
            <option v-for="o in screenResolutions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select></label>
        </template>
        <template v-else-if="selection.kind === 'camera'">
          <label>FPS<select :value="rtc.getCameraStreamFps(selectedId)" @change="rtc.setCameraStreamFps(selectedId, CAMERA_STREAM_FPS_OPTIONS[($event.target as HTMLSelectElement).selectedIndex].value)">
            <option v-for="o in CAMERA_STREAM_FPS_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select></label>
          <label>Resolution<select :value="rtc.getCameraStreamResolution(selectedId)" @change="rtc.setCameraStreamResolution(selectedId, rtc.cameraResolutions[($event.target as HTMLSelectElement).selectedIndex].value)">
            <option v-for="o in rtc.cameraResolutions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select></label>
        </template>
      </template>
    </div>
  </section>
</template>

<style scoped>
.tool { display: flex; align-items: center; justify-content: center; gap: 6px; padding: 8px; border-radius: 8px; font-size: 12px; font-weight: 600; }
.tool svg { width: 18px; height: 18px; }
.tool:hover { background: #ffffff10; color: white; }
.tool[aria-pressed=true] { color: var(--color-indigo-300); background: #6366f126; }
.tile { position: relative; container-type: size; box-shadow: inset 0 0 0 1px #ffffff0d; }
.speaking { outline: 3px solid var(--color-green-500); outline-offset: -3px; }
.avatar { width: min(128px, 46cqmin); aspect-ratio: 1; font-size: min(36px, 14cqmin); }
.speaking .avatar { box-shadow: 0 0 0 3px var(--color-green-500), 0 0 22px #22c55e40; }
.name svg { width: 14px; height: 14px; flex: none; color: var(--color-red-300); }
.filmstrip { align-self: end; width: 100%; height: var(--strip); overflow-x: auto; gap: 8px; justify-content: safe center; scrollbar-width: thin; }
.filmstrip .tile:not(.featured) { height: 100%; aspect-ratio: 16 / 9; border-radius: 10px; }
/* Stay in the same keyed list so switching focus never reattaches a live track. */
.featured { position: absolute; inset: 0 0 calc(var(--strip) * 1.1); }
.tile:fullscreen { border-radius: 0; outline: none; background: black; }
.tile:fullscreen:not(:hover, :focus-within) .name { opacity: 0; }
.tile-menu > label { display: flex; align-items: center; justify-content: space-between; }
.tile-menu select { padding: 6px; border-radius: 6px; background: var(--color-zinc-900); max-width: 60%; }
@media (hover: hover) {
  .tile:not(:hover, :focus-within) :is(.actions, .stream-audio) { opacity: 0; pointer-events: none; }
}
@container (width < 300px) { .stream-audio { display: none; } }
@container (width >= 300px) { .name:has(+ .stream-audio) { max-width: calc(100% - 164px); } }
@container (height < 140px) {
  .name { bottom: 3px; left: 3px; padding: 1px 5px; font-size: 11px; }
  .actions { top: 3px; right: 3px; }
  .actions .tool { padding: 4px; }
}
@container (height < 80px) {
  .actions .pip { display: none; }
  .name { max-width: calc(100% - 32px); }
}
</style>
