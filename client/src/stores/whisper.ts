import { defineStore } from 'pinia'
import { computed, defineAsyncComponent, reactive, ref, shallowReactive, watch } from 'vue'
import { openDialog } from '../ui/dialogs'
import { notify } from '../ui/notices'
import { applyElementVolume } from '../utils/audioVolume'
import { microphoneProducerOptions } from '../utils/microphoneBitrate'
import { storedRef } from '../utils/preferences'
import { voiceGate } from '../utils/voiceGate'
import { useChatStore } from './chat'
import { onServerEvent, onServerReset } from './serverEvents'
import { useVoiceControlStore } from './voiceControl'
import { useWebRtcStore } from './webrtc'

type Targets = { userIds: string[]; channelIds: string[] }
type IncomingWhisper = { userId: string; username: string; avatarUrl: string | null; active: boolean }

const IncomingWhispers = defineAsyncComponent(() => import('../components/voice/IncomingWhispers.vue'))
/** How long somebody can be blocked after they stopped whispering. */
const KEPT_MS = 6000

/** Talking to chosen people or channels only. The server decides who gets the sound; nobody else is told. */
export const useWhisperStore = defineStore('whisper', () => {
  const chat = useChatStore()
  const rtc = useWebRtcStore()
  const control = useVoiceControlStore()

  // --- Whispering to others ---

  /** Chosen people and channels, by server. */
  const allTargets = storedRef<Record<string, Targets>>('voice:whisper:v1', {})
  const serverKey = computed(() => chat.activeConnectionId ?? '')
  const targets = computed<Targets>(() => allTargets.value[serverKey.value] ?? { userIds: [], channelIds: [] })
  const users = computed(() => chat.users.filter(({ id }) => targets.value.userIds.includes(id)))
  const channels = computed(() => chat.channels.filter(({ id }) => targets.value.channelIds.includes(id)))
  const hasTargets = computed(() => users.value.length + channels.value.length > 0)
  const targetLabel = computed(() => [...users.value.map(({ username }) => username), ...channels.value.map(({ name }) => name)].join(', '))

  const toggleTarget = (kind: keyof Targets, id: string) => {
    const list = targets.value[kind]
    allTargets.value = {
      ...allTargets.value,
      [serverKey.value]: { ...targets.value, [kind]: list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id] }
    }
  }

  const isSupported = computed(() => control.serverVersion >= 2)
  const canWhisper = computed(() => isSupported.value && !control.speakProblem && chat.canInChannel(rtc.activeVoiceChannelId, 'whisper'))
  const isWhispering = computed(() => voiceGate.whispering)
  /** How many people hear the current whisper. Null until the server has answered. */
  const reached = ref<number | null>(null)
  let producer: any = null
  let creating = false

  const closeProducer = () => {
    producer?.close()
    producer = null
  }

  /** The microphone gets a copy of its own, because the original is silent for the call meanwhile. */
  const copyMicrophone = () => {
    const copy = rtc.localStream?.getAudioTracks()[0]?.clone()
    if (copy) copy.enabled = true
    return copy
  }

  async function openProducer() {
    const transport = rtc.sendTransport
    const track = copyMicrophone()
    if (!transport || transport.closed || !track || creating) return track?.stop()
    creating = true
    try {
      const created = await transport.produce({ ...microphoneProducerOptions(track, rtc.micBitrate), appData: { source: 'whisper' } })
      if (transport !== rtc.sendTransport || !rtc.localStream) return created.close()
      producer = created
      created.on('transportclose', () => { if (producer === created) producer = null })
      if (!voiceGate.whispering) created.pause()
    } catch (error) {
      track.stop()
      if (!voiceGate.whispering) return
      console.error('Could not whisper:', error)
      notify('Your whisper could not be sent.')
      stop()
    } finally {
      creating = false
    }
  }

  function start() {
    if (voiceGate.whispering || !rtc.activeVoiceChannelId) return
    if (!canWhisper.value) return notify(!isSupported.value ? 'This server does not support whispering.' : control.speakProblem || 'You cannot whisper here.')
    if (control.isSelfMuted || !rtc.localStream) return notify('Unmute your microphone to whisper.')
    if (!hasTargets.value) return notify('Choose who you want to whisper to first.')
    reached.value = null
    // From here on the call hears nothing, before anything goes to the others.
    voiceGate.whispering = true
    chat.send('voice_whisper_start', {
      channel_id: rtc.activeVoiceChannelId,
      user_ids: users.value.map(({ id }) => id),
      channel_ids: channels.value.map(({ id }) => id)
    })
    if (producer && !producer.closed) producer.resume()
    else void openProducer()
  }

  function stop() {
    if (!voiceGate.whispering) return
    producer?.pause()
    voiceGate.whispering = false
    reached.value = null
    if (rtc.activeVoiceChannelId) chat.send('voice_whisper_stop', { channel_id: rtc.activeVoiceChannelId })
  }

  /** For a key or button. Returns whether it means something right now. */
  const hold = (held: boolean): boolean => {
    if (held && !rtc.activeVoiceChannelId) return false
    if (held) start()
    else stop()
    return true
  }
  // Muting has to silence a whisper too, because its copy of the microphone does not follow the original.
  watch(() => control.isSelfMuted || !canWhisper.value, (silent) => { if (silent) stop() }, { flush: 'sync' })

  // The microphone was opened again with other settings, or closed.
  watch(() => rtc.localStream, () => {
    if (!producer) return
    const track = copyMicrophone()
    if (!track) {
      stop()
      closeProducer()
      return
    }
    // Replacing keeps the producer paused if it is.
    producer.replaceTrack({ track }).catch(() => { track.stop(); closeProducer() })
  })
  watch(() => rtc.micBitrate, (maxBitrate) => { producer?.setRtpEncodingParameters({ maxBitrate }).catch(() => {}) })

  onServerEvent('voice_whisper_reached', ({ channel_id, count }) => {
    if (channel_id === rtc.activeVoiceChannelId && voiceGate.whispering) reached.value = Number(count) || 0
  })
  onServerEvent('voice_whisper_refused', ({ channel_id, message }) => {
    if (channel_id !== rtc.activeVoiceChannelId || !voiceGate.whispering) return
    notify(message)
    stop()
  })

  // --- Hearing others whisper ---

  const incoming = reactive(new Map<string, IncomingWhisper>())
  const blockedIds = ref<string[]>([])
  const playing = shallowReactive(new Map<string, { userId: string; consumer: any; audio: HTMLAudioElement }>())
  const removals = new Map<string, ReturnType<typeof setTimeout>>()
  let isShown = false

  const applyVolume = ({ userId, audio }: { userId: string; audio: HTMLAudioElement }) => {
    const volume = (rtc.outputVolume / 100) * rtc.getVoiceParticipantVolume(userId)
    applyElementVolume(audio, volume, rtc.isDeafened || rtc.isVoiceParticipantMuted(userId))
  }
  watch(() => [...playing.values()].map(({ userId }) => [
    rtc.outputVolume, rtc.isDeafened, rtc.getVoiceParticipantVolume(userId), rtc.isVoiceParticipantMuted(userId)
  ].join()).join(';'), () => playing.forEach(applyVolume))
  watch(() => rtc.selectedOutputDeviceId, () => playing.forEach(({ audio }) => rtc.applyOutputSettingsToAudioElement(audio)))

  const stopPlaying = (consumerId: string) => {
    const entry = playing.get(consumerId)
    if (!entry) return
    playing.delete(consumerId)
    entry.consumer.close()
    entry.audio.pause()
    entry.audio.srcObject = null
  }

  onServerEvent('voice_whisper_consumer', async ({ channel_id, transport_id, consumer_id, producer_id, user_id, rtpParameters }) => {
    const transport = rtc.recvTransport
    if (channel_id !== rtc.activeVoiceChannelId || transport?.id !== transport_id) return
    try {
      const consumer = await transport.consume({ id: consumer_id, producerId: producer_id, kind: 'audio', rtpParameters })
      if (transport !== rtc.recvTransport) return consumer.close()
      const audio = new Audio()
      audio.srcObject = new MediaStream([consumer.track])
      audio.autoplay = true
      const entry = { userId: user_id, consumer, audio }
      playing.set(consumer_id, entry)
      applyVolume(entry)
      await rtc.applyOutputSettingsToAudioElement(audio)
      audio.play().catch((error) => console.warn('Could not play a whisper:', error))
      chat.send('voice_whisper_ready', { channel_id, consumer_id })
    } catch (error) {
      console.error('Could not receive a whisper:', error)
    }
  })

  const setIncoming = (userId: string, active: boolean, user?: { username?: string; avatar_url?: string | null }) => {
    clearTimeout(removals.get(userId))
    const known = incoming.get(userId)
    if (!active) {
      if (known) known.active = false
      removals.set(userId, setTimeout(() => incoming.delete(userId), KEPT_MS))
      return
    }
    incoming.set(userId, { userId, active, username: user?.username ?? 'Somebody', avatarUrl: user?.avatar_url ?? null })
    if (!isShown) openDialog(IncomingWhispers)
    isShown = true
  }
  onServerEvent('voice_whisper_state', ({ channel_id, user_id, active, user }) => {
    if (channel_id === rtc.activeVoiceChannelId) setIncoming(user_id, active === true, user)
  })
  onServerEvent('voice_whisper_ended', ({ user_id, consumer_id }) => {
    stopPlaying(consumer_id)
    setIncoming(user_id, false)
  })

  onServerEvent('voice_whisper_blocks', ({ user_ids }) => { blockedIds.value = Array.isArray(user_ids) ? user_ids : [] })
  onServerEvent('voice_channel_joined', ({ voice_version }) => { if (Number(voice_version) >= 2) chat.send('get_voice_whisper_blocks', {}) })
  const setBlocked = (userId: string, blocked: boolean) => {
    chat.send('voice_whisper_block', { user_id: userId, blocked })
    if (blocked) incoming.delete(userId)
  }

  // Leaving a call ends everything about it.
  watch(() => rtc.activeVoiceChannelId, () => {
    voiceGate.whispering = false
    reached.value = null
    closeProducer()
    for (const id of [...playing.keys()]) stopPlaying(id)
    incoming.clear()
  }, { flush: 'sync' })
  onServerReset(() => { blockedIds.value = [] })

  return {
    targets, users, channels, hasTargets, targetLabel, toggleTarget,
    isSupported, canWhisper, isWhispering, reached, hold,
    incoming, blockedIds, setBlocked
  }
})
