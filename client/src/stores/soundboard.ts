import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { notify } from '../ui/notices'
import { applyElementVolume } from '../utils/audioVolume'
import { type Expression, expressionFileUrl } from '../utils/expressions'
import { storedRef } from '../utils/preferences'
import { getHttpBaseFromWsAddress } from '../utils/wsMessageCore'
import { useCallHostStore } from './callHost'
import { useExpressionsStore } from './expressions'
import { onCallEvent } from './serverEvents'
import { useVoiceControlStore } from './voiceControl'
import { useWebRtcStore } from './webrtc'

const SHOWN_MS = 4000
const MAX_AT_ONCE = 8
const MAX_KEPT = 30

/** Of this device, for all servers. */
export const soundboardVolume = storedRef('voice:soundboard:volume', 60)
export const soundboardMuted = storedRef('voice:soundboard:muted', false)

/** Playing sounds for a call. The server tells everybody in it what to play, and each app plays it by itself. */
export const useSoundboardStore = defineStore('soundboard', () => {
  const host = useCallHostStore()
  const rtc = useWebRtcStore()
  const control = useVoiceControlStore()
  const expressions = useExpressionsStore()

  const channelId = computed(() => rtc.activeVoiceChannelId)
  const canPlay = computed(() => !!channelId.value && expressions.callSounds.length > 0 && !control.speakProblem
    && host.canInChannel(channelId.value, 'use_soundboard'))

  const play = (soundId: string) => { host.send('play_sound', { channel_id: channelId.value, sound_id: soundId }) }

  /** What was played last, for a moment. */
  const latest = ref<{ by: string; name: string; emoji: string | null } | null>(null)
  let timer: number | undefined

  /** Files as blobs, because not every system can play them from the network. The oldest use is dropped first. */
  const files = new Map<string, Promise<Blob>>()
  const load = (url: string): Promise<Blob> => {
    const file = files.get(url) ?? fetch(url).then((response) => {
      if (!response.ok) throw new Error(`The sound is gone (${response.status})`)
      return response.blob()
    })
    files.delete(url)
    files.set(url, file)
    if (files.size > MAX_KEPT) files.delete(files.keys().next().value!)
    file.catch(() => files.delete(url))
    return file
  }

  /** Without a user it is a preview, which only this member hears and always wants to. */
  type Playing = { audio: HTMLAudioElement; volume: number; userId: string | null }
  const playing = new Set<Playing>()
  const isSilent = (userId: string | null) => userId !== null
    && (soundboardMuted.value || rtc.isDeafened || control.isServerDeafened || rtc.isVoiceParticipantMuted(userId))
  const applyVolume = ({ audio, volume, userId }: Playing) =>
    applyElementVolume(audio, volume / 100 * soundboardVolume.value / 100 * rtc.outputVolume / 100, isSilent(userId))
  watch(() => [soundboardVolume.value, soundboardMuted.value, rtc.outputVolume, rtc.isDeafened, control.isServerDeafened], () => {
    for (const entry of playing) applyVolume(entry)
  })
  watch(() => rtc.selectedOutputDeviceId, () => {
    for (const { audio } of playing) void rtc.applyOutputSettingsToAudioElement(audio)
  })
  watch(channelId, () => {
    for (const { audio } of playing) audio.pause()
    playing.clear()
    latest.value = null
  }, { flush: 'sync' })

  const start = async (url: string, volume: number, userId: string | null) => {
    if (isSilent(userId) || playing.size >= MAX_AT_ONCE) return
    const call = channelId.value
    const audio = new Audio()
    const entry = { audio, volume, userId }
    playing.add(entry)
    let address = ''
    const end = () => {
      playing.delete(entry)
      if (address) URL.revokeObjectURL(address)
      address = ''
    }
    try {
      address = URL.createObjectURL(await load(url))
      audio.src = address
      await rtc.applyOutputSettingsToAudioElement(audio)
      // The call ended, or the member went deaf meanwhile.
      if (call !== channelId.value || isSilent(userId)) return end()
      applyVolume(entry)
      audio.onended = audio.onerror = audio.onpause = end
      await audio.play()
    } catch (error) {
      console.warn('Could not play a sound:', error)
      end()
    }
  }

  onCallEvent('sound_played', (payload) => {
    if (payload.channel_id !== channelId.value || typeof payload.sound?.name !== 'string') return
    const url = expressionFileUrl(payload.sound.url, getHttpBaseFromWsAddress(host.address ?? '', window.location.origin))
    if (!url) return
    const userId = String(payload.user_id)
    void start(url, Number(payload.sound.volume), userId)
    latest.value = {
      by: userId === host.currentUser?.id ? 'You' : host.users.find(({ id }) => id === userId)?.username ?? 'Somebody',
      name: payload.sound.name,
      emoji: typeof payload.sound.emoji === 'string' ? payload.sound.emoji : null
    }
    window.clearTimeout(timer)
    timer = window.setTimeout(() => { latest.value = null }, SHOWN_MS)
  })
  onCallEvent('sound_refused', ({ message }) => { if (typeof message === 'string') notify(message) })

  const preview = ({ url, volume }: Expression) => {
    for (const { audio, userId } of playing) if (userId === null) audio.pause()
    return start(url, volume, null)
  }

  return { canPlay, latest, play, preview }
})
