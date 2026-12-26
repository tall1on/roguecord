import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, watch } from 'vue'
import type { Microphone } from '../audio/AudioProcessingPipeline'
import { notify } from '../ui/notices'
import { applyElementVolume } from '../utils/audioVolume'
import { canEncryptCalls, createCallSecret, type CallSecrets, type CallSource } from '../utils/callCrypto'
import type { CallMedia } from '../utils/callMedia'
import { callRelays } from '../utils/inboxRelays'
import { threadKey, type CallOutcome } from '../utils/inboxTypes'
import { inPrivateCall, isPrivateCallShown } from '../utils/privateCallState'
import { playSound } from '../utils/sounds'
import { useChatStore } from './chat'
import type { CallMessage } from './inbox'
import { useNotificationsStore } from './notifications'
import { useWebRtcStore } from './webrtc'

export type CallPhase = 'calling' | 'incoming' | 'connecting' | 'active' | 'lost'
type PrivateCall = {
  /** Of the message that invited to it. Empty until that was sent. */
  key: string
  room: string; server: string; peer: string; isCaller: boolean; video: boolean
  phase: CallPhase
  started?: number
}

const NO_BROWSER_SUPPORT = 'This browser cannot encrypt calls from end to end, so there are no private calls here. Use a current version of it, or the desktop app.'
const UNANSWERED_MS = 45_000
const CONNECT_MS = 30_000
/** An answer takes its own way and can come after the server closed the room. */
const LATE_ANSWER_MS = 3000
const RING_EVERY_MS = 3000

/**
 * A call between two people. It is not a voice channel: it belongs to the conversation, and the server in between cannot hear
 * it. There is one microphone, so a private call ends the call in a voice channel and the other way around.
 */
export const usePrivateCallStore = defineStore('privateCall', () => {
  const chat = useChatStore()
  const rtc = useWebRtcStore()
  const notifications = useNotificationsStore()
  const { inbox } = chat

  const call = ref<PrivateCall | null>(null)
  const remote = shallowReactive(new Map<CallSource, MediaStream>())
  const local = shallowReactive(new Map<CallSource, MediaStream>())
  /** Of the other person, from 0 to 1. */
  const volume = ref(1)
  const warning = ref('')
  /** Calls that ring on this device, by room. Also those that are not shown, to know when they were missed. */
  const ringing = new Map<string, string>()

  const me = () => chat.identityInfo?.fingerprint ?? ''
  const nameOf = (peer: string) => inbox.contacts.find(({ id }) => id === peer)?.name
    ?? inbox.letters.get(call.value?.key ?? '')?.names[peer] ?? peer.slice(0, 10)
  const name = computed(() => call.value ? nameOf(call.value.peer) : '')

  // --- Requests to the server of the call ---

  const requests = new Map<number, { resolve: (value: any) => void; reject: (reason: Error) => void }>()
  let nextRequest = 1
  const askServer = (server: string, type: string, payload: object = {}) => new Promise<any>((resolve, reject) => {
    const id = nextRequest++
    requests.set(id, { resolve, reject })
    inbox.submit({ type: 'relay', id, server, request: { type, payload: JSON.parse(JSON.stringify(payload)) } })
  })

  // --- Media ---

  let media: CallMedia | null = null
  let secret = ''
  let microphone: { session?: Microphone; capture: AbortController } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const players = new Map<CallSource, HTMLAudioElement>()

  const applyVolume = () => { for (const player of players.values()) applyElementVolume(player, rtc.outputVolume / 100 * volume.value, rtc.isDeafened) }
  watch([() => rtc.outputVolume, () => rtc.isDeafened, volume], applyVolume)
  watch(() => rtc.selectedOutputDeviceId, () => { for (const player of players.values()) void rtc.applyOutputSettingsToAudioElement(player) })

  const setRemote = (source: CallSource, track: MediaStreamTrack | null) => {
    remote.delete(source)
    players.get(source)?.pause()
    players.delete(source)
    if (!track) return
    const stream = new MediaStream([track])
    remote.set(source, stream)
    if (track.kind !== 'audio') return
    const player = new Audio()
    player.srcObject = stream
    players.set(source, player)
    applyVolume()
    void rtc.applyOutputSettingsToAudioElement(player)
    void player.play().catch(() => { warning.value = 'The browser blocked the sound. Click anywhere in the app.' })
  }

  const closeMicrophone = () => {
    microphone?.capture.abort()
    microphone?.session?.destroy()
    microphone = null
  }
  const applyTransmission = () => { for (const track of microphone?.session?.output.getAudioTracks() ?? []) track.enabled = rtc.isTransmitting }
  /** The microphone is really closed while it is muted, like in voice channels. */
  const updateMicrophone = async () => {
    const current = media
    closeMicrophone()
    if (!current) return
    if (rtc.isMuted || rtc.isDeafened) return current.publish('microphone', null)
    const capture = new AbortController()
    const own = microphone = { capture } as NonNullable<typeof microphone>
    try {
      const { openChosenMicrophone } = await import('../audio/AudioProcessingPipeline')
      const session = await openChosenMicrophone(rtc.selectedInputDeviceId, { ...rtc.voiceSettings }, rtc.inputVolume,
        () => {}, (message) => { warning.value = message }, capture.signal)
      if (microphone !== own) return session.destroy()
      own.session = session
      session.input.getAudioTracks()[0]!.onended = () => { if (microphone === own) warning.value = 'Microphone disconnected. Mute and unmute to try again.' }
      applyTransmission()
      await current.publish('microphone', session.output.getAudioTracks()[0]!)
    } catch (error) {
      if (capture.signal.aborted) return
      console.warn('Microphone of the private call:', error)
      warning.value = 'Microphone unavailable. Check your device and permissions, then mute and unmute.'
    }
  }
  watch([() => rtc.isMuted, () => rtc.isDeafened, () => rtc.selectedInputDeviceId], (_, [wasMuted, wasDeafened, device]) => {
    const wasOpen = !wasMuted && !wasDeafened
    const isOpen = !rtc.isMuted && !rtc.isDeafened
    if (media && (wasOpen !== isOpen || (isOpen && device !== rtc.selectedInputDeviceId))) void updateMicrophone()
  })
  watch(() => rtc.isTransmitting, applyTransmission, { flush: 'sync' })
  watch([() => rtc.voiceSettings, () => rtc.inputVolume], () => microphone?.session?.update({ ...rtc.voiceSettings }, rtc.inputVolume), { deep: true })

  const stopLocal = (source: CallSource) => {
    for (const track of local.get(source)?.getTracks() ?? []) track.stop()
    if (local.delete(source)) media?.unpublish(source)
  }
  const publishLocal = async (source: CallSource, track: MediaStreamTrack, current: CallMedia) => {
    if (current !== media) return track.stop()
    local.set(source, new MediaStream([track]))
    // The browser has its own button to stop sharing.
    track.addEventListener('ended', () => {
      if (!local.get(source)?.getTracks().includes(track)) return
      stopLocal(source)
      if (source === 'screen') stopLocal('sound')
    })
    try {
      await current.publish(source, track)
    } catch (error) {
      stopLocal(source)
      throw error
    }
  }
  const starting = ref(false)
  const share = async (work: (current: CallMedia) => Promise<void>, problem: string) => {
    if (!media || starting.value) return
    starting.value = true
    warning.value = ''
    try {
      await work(media)
    } catch (error) {
      // Closing the picker of the browser is not a problem.
      if (!(error instanceof DOMException && error.name === 'NotAllowedError' && problem.startsWith('Screen'))) warning.value = problem
    } finally {
      starting.value = false
    }
  }
  const toggleCamera = () => local.has('camera') ? stopLocal('camera') : share(async (current) => {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } })
    await publishLocal('camera', stream.getVideoTracks()[0]!, current)
  }, 'Camera unavailable. Check your device and permissions.')
  const toggleScreen = () => {
    if (local.has('screen')) {
      stopLocal('screen')
      return stopLocal('sound')
    }
    return share(async (current) => {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: true })
      const [picture] = stream.getVideoTracks()
      const [sound] = stream.getAudioTracks()
      picture!.contentHint = 'detail'
      await publishLocal('screen', picture!, current)
      if (sound) await publishLocal('sound', sound, current)
    }, 'Screen sharing is not possible here.')
  }

  // --- The way of a call ---

  const setPhase = (phase: CallPhase) => { if (call.value) call.value.phase = phase }
  let ringTimer: ReturnType<typeof setInterval> | undefined
  watch(() => call.value?.phase, (phase) => {
    clearInterval(ringTimer)
    isPrivateCallShown.value = !!phase
    inPrivateCall.value = phase === 'connecting' || phase === 'active' || phase === 'lost'
    if (phase !== 'incoming' || rtc.isDeafened) return
    playSound('call')
    ringTimer = setInterval(() => playSound('call'), RING_EVERY_MS)
  }, { flush: 'sync' })

  const clear = () => {
    clearTimeout(timer)
    call.value = null
    secret = ''
    volume.value = 1
    warning.value = ''
    closeMicrophone()
    for (const source of [...local.keys()]) stopLocal(source)
    media?.close()
    media = null
    for (const source of [...remote.keys()]) setRemote(source, null)
  }
  /** Ends the call on this side, writes it down, and tells the server. */
  const finish = (outcome: CallOutcome, notice = '') => {
    const current = call.value
    if (!current) return
    const { key, room, server, started } = current
    clear()
    if (room) askServer(server, 'call_leave', { room }).catch(() => { /* It is over there already. */ })
    if (key) inbox.submit({ type: 'reportCall', key, event: 'end', outcome, started, ended: started ? Date.now() : undefined })
    if (notice) notify(notice)
  }
  const fail = (reason?: unknown) => finish(call.value?.started ? 'ended' : 'failed',
    `The call ended. ${reason instanceof Error && reason.message ? reason.message : 'There was no connection.'}`)

  const connect = async (secrets: CallSecrets) => {
    const current = call.value
    if (!current) return
    setPhase('connecting')
    if (rtc.activeVoiceChannelId) rtc.leaveVoiceChannel()
    clearTimeout(timer)
    timer = setTimeout(() => fail(), CONNECT_MS)
    const isCurrent = () => call.value?.room === current.room
    try {
      const { createCallMedia } = await import('../utils/callMedia')
      const next = await createCallMedia({
        me: me(), secrets,
        ask: (type, payload) => askServer(current.server, type, { ...payload, room: current.room }),
        onRemote: (source, track) => { if (isCurrent()) setRemote(source, track) },
        onConnection: (state) => {
          if (!isCurrent()) return
          if (state === 'failed') return fail()
          if (state === 'lost') return setPhase('lost')
          clearTimeout(timer)
          call.value!.started ??= Date.now()
          if (isReachable()) setPhase('active')
        },
        onUnreadable: () => { if (isCurrent()) fail(new Error('What arrived could not be decrypted.')) }
      })
      if (!isCurrent()) return next.close()
      media = next
      for (const event of early.splice(0)) await next.receive(event)
      await updateMicrophone()
      if (current.video && isCurrent()) await toggleCamera()
    } catch (error) {
      if (isCurrent()) fail(error)
    }
  }
  /** Media of the other side that arrived before this side was ready. */
  const early: any[] = []

  const start = async (peer: string, video: boolean) => {
    if (call.value) return notify('You are already in a private call.')
    if (!canEncryptCalls()) return notify(NO_BROWSER_SUPPORT)
    const [relay] = callRelays(inbox.relays, peer)
    if (!relay) return notify('No server that you share relays calls right now.')
    call.value = { key: '', room: '', server: relay.server, peer, isCaller: true, video, phase: 'calling' }
    early.length = 0
    const current = call.value
    try {
      const { room } = await askServer(relay.server, 'call_open', { peer })
      if (call.value !== current) return void askServer(relay.server, 'call_leave', { room }).catch(() => {})
      current.room = room
      secret = createCallSecret()
      inbox.submit({ type: 'call', members: [me(), peer].sort(), call: { room, server: relay.server, secret, video } })
      timer = setTimeout(() => finish('missed', `${name.value} did not answer.`), UNANSWERED_MS)
    } catch (error) {
      if (call.value !== current) return
      clear()
      notify(error instanceof Error ? error.message : 'The call could not start.')
    }
  }

  const ring = (key: string) => {
    const letter = inbox.letters.get(key)
    if (!letter?.call || inbox.isBlocked(letter.sender)) return
    const { room, server, video } = letter.call
    ringing.set(room, key)
    if (call.value) {
      ringing.delete(room)
      inbox.submit({ type: 'reportCall', key, event: 'busy', outcome: 'busy' })
      askServer(server, 'call_leave', { room }).catch(() => {})
      return notifications.notifyPrivate('Missed call', letter, 'You were in another private call.')
    }
    // It goes on ringing for the caller, who does not learn why nobody answers.
    if (notifications.doNotDisturb()) return
    call.value = { key, room, server, peer: letter.sender, isCaller: false, video, phase: 'incoming' }
    early.length = 0
    notifications.notifyPrivate('Call', letter, 'Open Roguecord to answer.')
  }
  const accept = async (video = false) => {
    const current = call.value
    const invite = inbox.letters.get(current?.key ?? '')
    if (current?.phase !== 'incoming' || !invite?.call) return
    if (!canEncryptCalls()) {
      warning.value = NO_BROWSER_SUPPORT
      return
    }
    const { secret: callerSecret } = invite.call
    current.video = video
    setPhase('connecting')
    try {
      await askServer(current.server, 'call_join', { room: current.room })
      ringing.delete(current.room)
      if (call.value !== current) return
      const calleeSecret = createCallSecret()
      inbox.submit({ type: 'reportCall', key: current.key, event: 'accept', secret: calleeSecret })
      inbox.submit({ type: 'read', key: current.key })
      await connect({ room: current.room, caller: current.peer, callee: me(), letter: current.key, callerSecret, calleeSecret })
    } catch (error) {
      if (call.value !== current) return
      ringing.delete(current.room)
      clear()
      notify(error instanceof Error ? error.message : 'The call could not start.')
    }
  }
  const decline = () => {
    const current = call.value
    if (current?.phase !== 'incoming') return
    ringing.delete(current.room)
    clear()
    inbox.submit({ type: 'reportCall', key: current.key, event: 'decline' })
    inbox.submit({ type: 'read', key: current.key })
    askServer(current.server, 'call_leave', { room: current.room }).catch(() => {})
  }
  const hangUp = () => {
    const current = call.value
    if (!current) return
    if (current.phase === 'incoming') return decline()
    finish(current.started ? 'ended' : current.isCaller && current.phase === 'calling' ? 'cancelled' : 'failed')
  }

  // --- Messages from the worker ---

  /** Nobody took it here, and it stopped ringing. */
  const missed = (room: string) => {
    const key = ringing.get(room)!
    ringing.delete(room)
    if (call.value?.room === room) clear()
    inbox.submit({ type: 'reportCall', key, event: 'end', outcome: 'missed' })
    const letter = inbox.letters.get(key)
    if (letter) notifications.notifyPrivate('Missed call', letter, 'Open Roguecord to call back.')
  }
  const receiveEvent = (event: any) => {
    const current = call.value
    if (event.event === 'closed' && ringing.has(event.room)) return missed(event.room)
    if (event.event === 'taken') {
      ringing.delete(event.room)
      if (current?.room === event.room && current?.phase === 'incoming') clear()
      return
    }
    if (!current || current.room !== event.room || current.server !== event.server) return
    if (event.event === 'joined') setPhase('connecting')
    else if (event.event === 'stopped') media?.stopped(event.id)
    else if (event.event === 'consumer') {
      if (media) media.receive(event).catch((error) => console.warn('Media of the private call:', error))
      else early.push(event)
    } else if (event.event === 'closed') {
      current.room = ''
      if (current.started) return finish('ended')
      clearTimeout(timer)
      timer = setTimeout(() => finish('failed', 'The call ended.'), LATE_ANSWER_MS)
    }
  }
  const handle = ({ type, value }: CallMessage) => {
    const current = call.value
    switch (type) {
      case 'relayed': {
        const request = requests.get(value.id)
        requests.delete(value.id)
        if (value.error) request?.reject(new Error(value.error))
        else request?.resolve(value.payload)
        break
      }
      case 'ring': ring(value); break
      case 'callEvent': receiveEvent(value); break
      case 'calling':
        if (current?.isCaller && inbox.letters.get(value)?.call?.room === current.room) current.key = value
        // It was cancelled before the message was written.
        else inbox.submit({ type: 'reportCall', key: value, event: 'end', outcome: 'cancelled' })
        break
      case 'callFailed': if (current?.room === value) finish('failed', 'The call could not start.'); break
      case 'callAnswer': {
        if (!current?.isCaller || current.key !== value.key) break
        if (value.secret) void connect({ room: current.room, caller: me(), callee: current.peer, letter: current.key, callerSecret: secret, calleeSecret: value.secret })
        else {
          const text = inbox.letters.get(value.key)?.call?.outcome === 'busy' ? `${name.value} is in another call.` : `${name.value} declined the call.`
          clear()
          notify(text)
        }
        break
      }
      case 'callOver':
        // Another device of this person took or ended it.
        for (const [room, key] of ringing) if (key === value) ringing.delete(room)
        if (current?.key === value && current?.phase === 'incoming') clear()
    }
  }

  // --- What else ends or interrupts a call ---

  const isReachable = () => inbox.relays.some(({ server }) => server === call.value?.server)
  watch(isReachable, async (isHere) => {
    const current = call.value
    if (!current?.room || !media) return
    if (!isHere) return setPhase('lost')
    try {
      await askServer(current.server, 'call_return', { room: current.room })
      await media?.announce()
      if (call.value === current && current.started) setPhase('active')
    } catch (error) {
      if (call.value === current) fail(error)
    }
  })
  watch(() => rtc.activeVoiceChannelId, (channelId) => { if (channelId && inPrivateCall.value) hangUp() })
  watch(() => chat.identityInfo?.fingerprint, () => {
    ringing.clear()
    requests.clear()
    clear()
  }, { flush: 'sync' })
  watch(() => call.value ? inbox.isBlocked(call.value.peer) : false, (blocked) => { if (blocked) hangUp() })
  window.addEventListener('pagehide', () => { if (call.value && call.value.phase !== 'incoming') hangUp() })

  return {
    call, name, remote, local, volume, warning, starting,
    thread: computed(() => call.value ? threadKey([me(), call.value.peer]) : ''),
    start, accept, decline, hangUp, toggleCamera, toggleScreen, handle
  }
})
