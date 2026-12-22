import { ref, shallowRef, triggerRef } from 'vue'
import { isTauri } from '../utils/isTauri'
import {
  applyVoiceCameraTrackPreference,
  getDriveCameraCaptureConstraints,
  getDriveCameraSimulcastProducerOptions,
  getVoiceCameraResolutionShortSide,
  type CameraStreamPreference
} from '../utils/driveCamera'
import {
  produceVideoWithSimulcast,
  type VideoProducerOptions
} from '../utils/videoSimulcast'
import {
  createOrientationAwareStream,
  hasConfiguredCameraRotation,
  loadCameraRotation,
  markCameraRotationConfigured,
  normalizeCameraRotation,
  saveCameraRotation,
  type CameraPipelineQuality,
  type CameraRotation,
  type OrientationAwareStream
} from '../utils/cameraOrientation'

type CameraShareOptions = {
  getChannelId: () => string | null
  isDriveChannel: () => boolean
  getSendTransport: () => any | null
  publishCamera?: (transport: any, track: MediaStreamTrack, plan: (current: MediaStreamTrack) => VideoProducerOptions) => Promise<any>
  getDevice: () => { canProduce: (kind: 'video') => boolean } | null
  waitForSendTransport: () => Promise<any | null>
  getUserId: () => string | null | undefined
  setUserStream: (userId: string, stream: MediaStream) => void
  deleteUserStream: (userId: string) => void
  send: (type: string, payload: Record<string, unknown>) => void
  /** Overrides the drive-only restriction so camera sharing also works in regular voice channels. */
  isChannelSupported?: () => boolean
  getCaptureConstraints?: () => MediaStreamConstraints
  getProducerOptions?: (
    outputTrack?: MediaStreamTrack | null,
    captureTrack?: MediaStreamTrack | null
  ) => VideoProducerOptions
  getPipelineOptions?: () => CameraPipelineQuality
  /** Optional extra device tuning applied to the raw camera track right after capture. */
  prepareCaptureTrack?: (track: MediaStreamTrack) => Promise<void>
}

// Bounded retries so a persistent failure (no camera, no transport) cannot spin forever.
const MAX_RESUME_ATTEMPTS = 4
const RESUME_RETRY_MS = 1000
const MAX_CAPTURE_RECOVERY_ATTEMPTS = 3
const CAPTURE_RECOVERY_RETRY_MS = 1000
const RECOVERY_STABLE_MS = 5000

export const useDriveCameraShare = (options: CameraShareOptions) => {
  const producer = shallowRef<any | null>(null)
  const stream = shallowRef<MediaStream | null>(null)
  const error = ref<string | null>(null)
  const starting = ref(false)
  const cameraChoices = shallowRef<MediaDeviceInfo[]>([])
  let pendingChoice: ((id: string | null) => void) | undefined
  let cameraId = ''
  const chooseCamera = (id: string | null) => {
    if (id !== null && !cameraChoices.value.some(device => device.deviceId === id)) return
    pendingChoice?.(id)
    pendingChoice = undefined
    cameraChoices.value = []
  }
  const detached = ref(false)
  const rotation = ref<CameraRotation>(loadCameraRotation())
  const previewing = ref(false)
  const previewStream = shallowRef<MediaStream | null>(null)
  let generation = 0
  let orientationStream: OrientationAwareStream | null = null
  let localOutput: MediaStream | null = null
  // Set when the user explicitly stops so environmental recovery never fights a deliberate stop.
  let userStopped = false
  let resumeTimer: ReturnType<typeof setTimeout> | null = null
  let resumeAttempts = 0
  let resumeInFlight: { generation: number; promise: Promise<boolean> } | null = null
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null
  let recoveryAttempts = 0
  let recoveryResetTimer: ReturnType<typeof setTimeout> | null = null
  let visibilityBound = false

  const isSupportedChannel = () => options.isChannelSupported ? options.isChannelSupported() : options.isDriveChannel()
  const getCaptureConstraints = (): MediaStreamConstraints => {
    const constraints = options.getCaptureConstraints ? options.getCaptureConstraints() : getDriveCameraCaptureConstraints()
    if (!cameraId || options.isDriveChannel()) return constraints
    const video = typeof constraints.video === 'object' ? constraints.video : {}
    return { ...constraints, video: { ...video, deviceId: { exact: cameraId } } }
  }
  const getProducerOptions = (outputTrack?: MediaStreamTrack | null, captureTrack?: MediaStreamTrack | null): VideoProducerOptions => {
    if (options.getProducerOptions) {
      return options.getProducerOptions(outputTrack, captureTrack)
    }
    const outputSettings = outputTrack?.getSettings?.() ?? null
    const captureSettings = captureTrack?.getSettings?.() ?? null
    return getDriveCameraSimulcastProducerOptions(
      outputSettings?.width && outputSettings?.height ? outputSettings : captureSettings
    )
  }
  const getPipelineOptions = () => options.getPipelineOptions ? options.getPipelineOptions() : { frameRate: 20 }

  const clearResumeRetry = () => {
    if (resumeTimer !== null) { clearTimeout(resumeTimer); resumeTimer = null }
  }

  const unbindVisibilityRecovery = () => {
    if (visibilityBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      visibilityBound = false
    }
  }

  const clearRecovery = () => {
    if (recoveryTimer !== null) { clearTimeout(recoveryTimer); recoveryTimer = null }
    unbindVisibilityRecovery()
  }

  const clearRecoveryReset = () => {
    if (recoveryResetTimer !== null) { clearTimeout(recoveryResetTimer); recoveryResetTimer = null }
  }

  // Once the capture has been healthy for a while, restore the recovery budget so a later,
  // unrelated outage can recover again without allowing a tight failure loop.
  const markCaptureHealthy = () => {
    clearRecoveryReset()
    recoveryResetTimer = setTimeout(() => { recoveryResetTimer = null; recoveryAttempts = 0 }, RECOVERY_STABLE_MS)
  }

  const cleanup = (notifyServer = true) => {
    chooseCamera(null)
    generation++
    starting.value = false
    detached.value = false
    previewing.value = false
    previewStream.value = null
    clearResumeRetry()
    clearRecovery()
    clearRecoveryReset()
    const producerId = producer.value?.id as string | undefined
    try {
      producer.value?.close()
    } catch (_error) {
      // no-op
    }
    producer.value = null

    const channelId = options.getChannelId()
    if (notifyServer && producerId && channelId) {
      options.send('close_producer', { channel_id: channelId, producer_id: producerId })
    }

    orientationStream?.dispose()
    orientationStream = null
    localOutput = null

    stream.value?.getVideoTracks().forEach((track) => {
      // Detach the handler before stopping so an expected teardown never looks like an unexpected
      // camera end (which would trigger the recovery path).
      track.onended = null
    })
    stream.value?.getTracks().forEach((track) => {
      try {
        track.stop()
      } catch (_error) {
        // no-op
      }
    })
    stream.value = null

    const userId = options.getUserId()
    if (userId) options.deleteUserStream(userId)
  }

  const stop = () => {
    userStopped = true
    resumeAttempts = 0
    recoveryAttempts = 0
    error.value = null
    cleanup()
  }

  const isCaptureCurrent = (
    requestGeneration: number, channelId: string, sendTransport?: any
  ): boolean => generation === requestGeneration
    && options.getChannelId() === channelId
    && isSupportedChannel()
    && (sendTransport === undefined || options.getSendTransport() === sendTransport)

  /**
   * Closes the SFU producer but keeps the local capture (camera stream + orientation pipeline)
   * alive so a short websocket/WebRTC outage does not interrupt an in-progress recording.
   */
  const detach = () => {
    if (previewing.value) return
    if (!localOutput && !producer.value) return
    const current = producer.value
    producer.value = null
    try {
      current?.close()
    } catch (_error) {
      // no-op
    }
    detached.value = true
  }

  const discardProducer = (cameraProducer: any, channelId: string) => {
    if (!cameraProducer) return
    const producerId = cameraProducer?.id as string | undefined
    try {
      cameraProducer.close?.()
    } catch (_error) {
      // no-op
    }
    if (producerId) {
      options.send('close_producer', { channel_id: channelId, producer_id: producerId })
    }
  }

  const currentOutputTrack = (): { stream: MediaStream | null; track: MediaStreamTrack | null } => {
    const oriented = orientationStream?.stream ?? null
    if (oriented) {
      const track = oriented.getVideoTracks()[0] ?? null
      if (track) return { stream: oriented, track }
    }
    const raw = stream.value
    if (raw) {
      const track = raw.getVideoTracks()[0] ?? null
      if (track) return { stream: raw, track }
    }
    return { stream: null, track: null }
  }

  const publishCamera = (transport: any, track: MediaStreamTrack) => {
    const plan = (current: MediaStreamTrack) => getProducerOptions(current, stream.value?.getVideoTracks()[0] ?? null)
    return options.publishCamera?.(transport, track, plan) ?? produceVideoWithSimulcast(transport, {
      track, producerOptions: plan(track), appData: { source: 'camera' }
    })
  }

  const publish = async (
    requestGeneration: number,
    channelId: string,
    sendTransport: any,
    outputStream: MediaStream,
    outputTrack: MediaStreamTrack
  ): Promise<boolean> => {
    const produce = (track: MediaStreamTrack) => publishCamera(sendTransport, track)

    let activeTrack = outputTrack
    let activeStream = outputStream
    let cameraProducer = await produce(activeTrack)
    if (!isCaptureCurrent(requestGeneration, channelId, sendTransport)) {
      discardProducer(cameraProducer, channelId)
      return false
    }

    // If the orientation pipeline fell back to another backend while the producer was being
    // created, move the producer onto the live replacement track instead of publishing a dead one.
    const latest = currentOutputTrack()
    if (latest.track && latest.track !== activeTrack && latest.track.readyState === 'live') {
      let replaced = false
      if (typeof cameraProducer?.replaceTrack === 'function') {
        try {
          await cameraProducer.replaceTrack(latest.track)
          replaced = true
        } catch (_error) {
          replaced = false
        }
      }
      if (!isCaptureCurrent(requestGeneration, channelId, sendTransport)) {
        discardProducer(cameraProducer, channelId)
        return false
      }
      if (replaced) {
        activeTrack = latest.track
        activeStream = latest.stream ?? activeStream
      } else {
        discardProducer(cameraProducer, channelId)
        cameraProducer = await produce(latest.track)
        if (!isCaptureCurrent(requestGeneration, channelId, sendTransport)) {
          discardProducer(cameraProducer, channelId)
          return false
        }
        activeTrack = latest.track
        activeStream = latest.stream ?? activeStream
      }
    }

    producer.value = cameraProducer
    localOutput = activeStream
    previewing.value = false
    previewStream.value = null
    // A successful re-publish is a fresh resume cycle.
    resumeAttempts = 0
    clearResumeRetry()
    markCaptureHealthy()
    const userId = options.getUserId()
    if (userId) options.setUserStream(userId, activeStream)
    // Keep the capture alive on transport loss so a short outage does not stop the recording.
    cameraProducer.on('transportclose', () => detach())
    return true
  }

  const reportStartError = (cause: unknown) => {
    const errorName = cause instanceof DOMException ? cause.name : ''
    error.value = errorName === 'NotAllowedError' || errorName === 'SecurityError'
      ? 'Camera permission was denied. Allow camera access in your browser or system settings to share your view.'
      : errorName === 'NotFoundError' || errorName === 'OverconstrainedError'
        ? 'No compatible camera is available on this device.'
        : 'Could not start camera sharing. Check your connection and try again.'
    console.error('[WebRTC][camera] Failed to start camera share:', cause)
  }

  /**
   * Re-acquires a fresh camera after the OS/browser ended the capture (screen lock, the phone
   * reclaiming the camera, a mobile background pause). The canvas pipeline keeps the published
   * track (and any in-progress recording) alive by swapping in the new source; only when no
   * pipeline exists is the producer re-created. Retries are bounded and deferred while the page is
   * hidden so a locked phone does not spin up the camera in the background.
   */
  const recoverPipelineSource = async (pipeline: OrientationAwareStream) => {
    if (userStopped) return
    try {
      const next = await navigator.mediaDevices.getUserMedia(getCaptureConstraints())
      if (userStopped || orientationStream !== pipeline) {
        next.getTracks().forEach((track) => track.stop())
        return
      }
      const nextTrack = next.getVideoTracks()[0]
      if (!nextTrack) {
        next.getTracks().forEach((track) => track.stop())
        scheduleCaptureRecovery()
        return
      }
      nextTrack.contentHint = 'motion'
      nextTrack.onended = onCaptureEnded
      const previous = stream.value
      stream.value = next
      pipeline.replaceSource(next)
      markCaptureHealthy()
      previous?.getVideoTracks().forEach((track) => { track.onended = null })
      previous?.getTracks().forEach((track) => {
        try { track.stop() } catch (_error) { /* no-op */ }
      })
    } catch (_cause) {
      scheduleCaptureRecovery()
    }
  }

  const attemptCaptureRecovery = () => {
    if (userStopped) return
    const pipeline = orientationStream
    if (pipeline) {
      void recoverPipelineSource(pipeline)
      return
    }
    cleanup()
    void beginCapture()
  }

  const scheduleCaptureRecovery = () => {
    if (userStopped || recoveryTimer !== null || recoveryAttempts >= MAX_CAPTURE_RECOVERY_ATTEMPTS) return
    const channelId = options.getChannelId()
    if (!channelId || !isSupportedChannel()) return
    // A new failure means the capture is not healthy: cancel the pending budget reset.
    clearRecoveryReset()
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      bindVisibilityRecovery()
      return
    }
    recoveryAttempts++
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null
      if (userStopped) return
      // The screen may have locked again while waiting; defer until the page is visible.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        bindVisibilityRecovery()
        return
      }
      attemptCaptureRecovery()
    }, CAPTURE_RECOVERY_RETRY_MS)
  }

  function onVisibilityChange() {
    if (userStopped) return
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
    unbindVisibilityRecovery()
    scheduleCaptureRecovery()
  }

  const bindVisibilityRecovery = () => {
    if (visibilityBound || typeof document === 'undefined') return
    document.addEventListener('visibilitychange', onVisibilityChange)
    visibilityBound = true
  }

  const onCaptureEnded = () => {
    if (userStopped) return
    scheduleCaptureRecovery()
  }

  const scheduleResumeRetry = () => {
    if (resumeTimer !== null || !detached.value || userStopped) return
    if (resumeAttempts >= MAX_RESUME_ATTEMPTS) return
    resumeAttempts++
    resumeTimer = setTimeout(() => {
      resumeTimer = null
      void resume()
    }, RESUME_RETRY_MS)
  }

  /** Re-publishes the preserved local capture on a new send transport after a reconnect. */
  const resumeInternal = async (): Promise<boolean> => {
    if (!detached.value || !localOutput) return false
    const channelId = options.getChannelId()
    if (!channelId || !isSupportedChannel()) return false
    const outputStream = localOutput
    const outputTrack = outputStream.getVideoTracks()[0]
    if (!outputTrack || outputTrack.readyState !== 'live') {
      // The preserved capture died while detached (for example the OS ended the camera track):
      // fall back to a fresh capture instead of leaving the camera silently off.
      cleanup(false)
      scheduleCaptureRecovery()
      return false
    }
    const requestGeneration = generation
    const isCurrent = (transport: any | null): boolean => generation === requestGeneration
      && detached.value
      && producer.value === null
      && options.getChannelId() === channelId
      && isSupportedChannel()
      && options.getSendTransport() === transport

    let sendTransport: any | null = null
    try {
      sendTransport = await options.waitForSendTransport()
    } catch (_cause) {
      if (generation === requestGeneration && detached.value && producer.value === null
        && options.getChannelId() === channelId && isSupportedChannel()) {
        scheduleResumeRetry()
      }
      return false
    }
    if (!isCurrent(sendTransport)) {
      // Left/cleaned up or switched transport while waiting: discard this stale continuation.
      return false
    }
    if (!sendTransport || !options.getDevice()?.canProduce('video')) {
      scheduleResumeRetry()
      return false
    }
    let cameraProducer: any = null
    try {
      const beforeProduce = currentOutputTrack()
      const sourceTrack = beforeProduce.track && beforeProduce.track.readyState === 'live'
        ? beforeProduce.track
        : outputTrack
      cameraProducer = await publishCamera(sendTransport, sourceTrack)
      if (!isCurrent(sendTransport)) {
        discardProducer(cameraProducer, channelId)
        return false
      }
      let activeStream = beforeProduce.stream ?? outputStream
      const latest = currentOutputTrack()
      if (latest.track && latest.track !== sourceTrack && latest.track.readyState === 'live') {
        if (typeof cameraProducer?.replaceTrack === 'function') {
          await cameraProducer.replaceTrack(latest.track)
          if (!isCurrent(sendTransport)) {
            discardProducer(cameraProducer, channelId)
            return false
          }
          activeStream = latest.stream ?? activeStream
        } else {
          discardProducer(cameraProducer, channelId)
          return false
        }
      } else if (latest.track === sourceTrack && latest.stream) {
        activeStream = latest.stream
      }
      cameraProducer.on('transportclose', () => detach())
      const userId = options.getUserId()
      if (userId) options.setUserStream(userId, activeStream)
      producer.value = cameraProducer
      localOutput = activeStream
      detached.value = false
      resumeAttempts = 0
      clearResumeRetry()
      // The camera can end while disconnected (a locked phone). The picture then stays frozen.
      if (orientationStream && stream.value?.getVideoTracks()[0]?.readyState !== 'live') {
        recoveryAttempts = 0
        scheduleCaptureRecovery()
      }
      return true
    } catch (_cause) {
      if (cameraProducer) discardProducer(cameraProducer, channelId)
      // Keep the capture and the detached flag so a later reconnect/retry can try again.
      if (isCurrent(sendTransport)) scheduleResumeRetry()
      return false
    }
  }

  const resume = (): Promise<boolean> => {
    if (!detached.value || !localOutput) return Promise.resolve(false)
    const entryGeneration = generation
    const existing = resumeInFlight
    if (existing && existing.generation === entryGeneration) return existing.promise
    const token: { generation: number; promise: Promise<boolean> } = {
      generation: entryGeneration,
      promise: Promise.resolve(false)
    }
    const run = async (): Promise<boolean> => {
      try {
        return await resumeInternal()
      } finally {
        if (resumeInFlight === token) resumeInFlight = null
      }
    }
    token.promise = run()
    resumeInFlight = token
    return token.promise
  }

  const beginCapture = async () => {
    const channelId = options.getChannelId()
    if (!channelId) {
      error.value = options.isDriveChannel()
        ? 'Join Drive Together before sharing your camera.'
        : 'Join a voice channel before sharing your camera.'
      return
    }
    if (!isSupportedChannel()) {
      error.value = options.isChannelSupported
        ? 'Camera sharing is not available in this channel.'
        : 'Camera sharing is available in Drive Together channels.'
      return
    }
    if (producer.value || starting.value || previewing.value) return
    // A preserved capture from before a reconnect is re-published, never captured twice.
    if (detached.value && localOutput) {
      void resume()
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      error.value = 'Camera access requires HTTPS (or localhost) and a browser that supports camera capture.'
      return
    }

    error.value = null
    starting.value = true
    const requestGeneration = ++generation
    let requestedStream: MediaStream | null = null
    let sendTransport: any

    try {
      // Device selection is local; the voice transport may arrive while the picker is open.
      if (!options.isDriveChannel() && !cameraId && navigator.mediaDevices.enumerateDevices) {
        const current = () => isCaptureCurrent(requestGeneration, channelId)
        const cameras = async () => (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput')
        let devices = await cameras()
        if (!current()) return
        if (!devices.length || devices.some(d => !d.deviceId || !d.label)) {
          // Browsers can hide all but one camera until a local capture grants permission.
          const probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
          try { devices = await cameras() }
          finally { probe.getTracks().forEach(track => track.stop()) }
          if (!current()) return
        }
        if (devices.length > 1 || (devices.length === 1 && isTauri())) {
          if (devices.some(d => !d.deviceId)) {
            error.value = 'Cannot identify cameras. Check camera permissions and try again.'
            return
          }
          const id = await new Promise<string | null>(resolve => {
            pendingChoice = resolve
            cameraChoices.value = devices
          })
          if (!current() || !id) return
          cameraId = id
        } else cameraId = devices[0]?.deviceId ?? ''
      }
      sendTransport = await options.waitForSendTransport()
      if (!isCaptureCurrent(requestGeneration, channelId, sendTransport)) return
      if (!sendTransport) {
        error.value = 'Voice is not connected. Rejoin the channel before sharing your camera.'
        return
      }
      if (!options.getDevice()?.canProduce('video')) {
        error.value = 'This connection cannot publish camera video.'
        return
      }
      requestedStream = await navigator.mediaDevices.getUserMedia(getCaptureConstraints())
      const videoTrack = requestedStream.getVideoTracks()[0]
      if (!videoTrack) {
        requestedStream.getTracks().forEach((track) => track.stop())
        error.value = 'No camera video track was provided by the browser.'
        return
      }
      if (!isCaptureCurrent(requestGeneration, channelId, sendTransport)) {
        requestedStream.getTracks().forEach((track) => track.stop())
        return
      }

      if (options.prepareCaptureTrack) {
        await options.prepareCaptureTrack(videoTrack)
        if (!isCaptureCurrent(requestGeneration, channelId, sendTransport)) {
          requestedStream.getTracks().forEach((track) => track.stop())
          return
        }
      }

      videoTrack.contentHint = 'motion'
      stream.value = requestedStream
      // An unexpected end (screen lock, another app claiming the camera) is recovered automatically
      // instead of silently dropping the driver's feed.
      videoTrack.onended = onCaptureEnded

      // Normalise the user's rotation choice into the encoded frames so every viewer and the
      // recording see the same picture without per-client CSS transforms. Regular voice cameras
      // at 0° publish the raw camera track directly: resolution/FPS presets are applied through
      // track constraints, so no canvas/WebCodecs re-encode is needed. This keeps native camera
      // color metadata intact (important for SDR feeds on HDR displays) and skips extra work.
      const needsOrientationPipeline = options.isDriveChannel() || rotation.value !== 0
      orientationStream = needsOrientationPipeline
        ? createTrackedOrientationStream(requestedStream)
        : null
      const outputTrack = orientationStream?.stream.getVideoTracks()[0] ?? videoTrack
      outputTrack.contentHint = 'motion'
      const outputStream = orientationStream?.stream ?? requestedStream
      localOutput = outputStream

      if (!hasConfiguredCameraRotation()) {
        // The orientation is unknown for this device/orientation: show the live preview and let the
        // user pick the rotation before anything is published. No producer exists yet, so nothing
        // leaves the device.
        previewing.value = true
        previewStream.value = outputStream
        return
      }

      await publish(requestGeneration, channelId, sendTransport, outputStream, outputTrack)
    } catch (cause) {
      if (!isCaptureCurrent(requestGeneration, channelId, sendTransport)) {
        requestedStream?.getTracks().forEach((track) => track.stop())
        if (requestedStream && stream.value === requestedStream) cleanup(false)
        return
      }
      reportStartError(cause)
      cleanup()
    } finally {
      if (generation === requestGeneration) starting.value = false
    }
  }

  /** Starts or retries a camera share. A deliberate start resets the automatic recovery budget. */
  const start = (): Promise<void> => {
    if (!starting.value && !producer.value && !previewing.value && !detached.value) cameraId = ''
    userStopped = false
    recoveryAttempts = 0
    resumeAttempts = 0
    clearRecovery()
    clearResumeRetry()
    return beginCapture()
  }

  /** Confirms the first-run orientation preview and publishes the camera. */
  const confirmRotation = async (): Promise<boolean> => {
    if (!previewing.value || !localOutput) return false
    const requestGeneration = generation
    const channelId = options.getChannelId()
    if (!channelId || !isSupportedChannel()) {
      cleanup(false)
      return false
    }

    starting.value = true
    try {
      const sendTransport = await options.waitForSendTransport()
      if (!sendTransport || generation !== requestGeneration || !isSupportedChannel()) {
        error.value = 'Camera sharing is not ready yet. Please try again in a moment.'
        cleanup(false)
        return false
      }
      if (!options.getDevice()?.canProduce('video')) {
        error.value = 'This connection cannot publish camera video.'
        cleanup(false)
        return false
      }
      const outputTrack = localOutput.getVideoTracks()[0]
      if (!outputTrack || outputTrack.readyState !== 'live') {
        cleanup(false)
        return false
      }

      const published = await publish(requestGeneration, channelId, sendTransport, localOutput, outputTrack)
      if (published) {
        saveCameraRotation(rotation.value)
        markCameraRotationConfigured()
      }
      return published
    } catch (cause) {
      reportStartError(cause)
      cleanup(false)
      return false
    } finally {
      starting.value = false
    }
  }

  /** Cancels the first-run orientation preview without publishing. */
  const cancelRotation = () => {
    if (!previewing.value) return
    error.value = null
    cleanup(false)
  }

  const replacePublishedTrack = async (activeProducer: any, track: MediaStreamTrack): Promise<void> => {
    if (typeof activeProducer?.replaceTrack !== 'function') return
    await activeProducer.replaceTrack(track)
  }

  function handleOrientationFallback(pipeline: OrientationAwareStream) {
    if (orientationStream !== pipeline) return
    const nextStream = pipeline.stream
    localOutput = nextStream
    const nextTrack = nextStream.getVideoTracks()[0] ?? null
    if (!nextTrack) return
    try { nextTrack.contentHint = 'motion' } catch (_error) { /* no-op */ }
    if (previewing.value) {
      previewStream.value = nextStream
      triggerRef(previewStream)
      return
    }
    const userId = options.getUserId()
    if (userId && (producer.value || detached.value)) options.setUserStream(userId, nextStream)
    if (producer.value) {
      void replacePublishedTrack(producer.value, nextTrack).catch(() => {
        scheduleCaptureRecovery()
      })
    }
  }

  function handleOrientationFatal(pipeline: OrientationAwareStream) {
    if (orientationStream !== pipeline) return
    orientationStream = null
    const rawStream = stream.value
    const rawTrack = rawStream?.getVideoTracks()[0] ?? null
    if (!rawStream || !rawTrack || rawTrack.readyState !== 'live') {
      scheduleCaptureRecovery()
      return
    }
    try { rawTrack.contentHint = 'motion' } catch (_error) { /* no-op */ }
    localOutput = rawStream
    if (previewing.value) {
      previewStream.value = rawStream
      return
    }
    const userId = options.getUserId()
    if (userId && (producer.value || detached.value)) options.setUserStream(userId, rawStream)
    if (producer.value) {
      void replacePublishedTrack(producer.value, rawTrack).catch(() => {
        scheduleCaptureRecovery()
      })
    }
  }

  function createTrackedOrientationStream(sourceStream: MediaStream): OrientationAwareStream | null {
    let pipeline: OrientationAwareStream | null = null
    pipeline = createOrientationAwareStream(sourceStream, {
      ...getPipelineOptions(),
      rotation: rotation.value,
      onFallback: () => {
        if (pipeline) handleOrientationFallback(pipeline)
      },
      onFatal: () => {
        if (pipeline) handleOrientationFatal(pipeline)
      }
    })
    return pipeline
  }

  /** Creates the transform pipeline on demand when a raw (0°) voice camera is rotated. */
  const ensureOrientationPipeline = () => {
    if (orientationStream) {
      orientationStream.setRotation(rotation.value)
      return
    }
    const rawStream = stream.value
    const rawTrack = rawStream?.getVideoTracks()[0] || null
    if (!rawStream || !rawTrack || rawTrack.readyState !== 'live') {
      scheduleCaptureRecovery()
      return
    }
    const pipeline = createTrackedOrientationStream(rawStream)
    if (!pipeline) return

    orientationStream = pipeline
    const nextStream = pipeline.stream
    const nextTrack = nextStream.getVideoTracks()[0] || null
    if (nextTrack) nextTrack.contentHint = 'motion'
    localOutput = nextStream

    if (previewing.value) {
      previewStream.value = nextStream
      return
    }

    const userId = options.getUserId()
    if (userId) options.setUserStream(userId, nextStream)
    if (producer.value && nextTrack) {
      void replacePublishedTrack(producer.value, nextTrack).catch(() => {
        scheduleCaptureRecovery()
      })
    }
  }

  /** Removes the transform pipeline again once rotation returns to 0°/360° in voice channels. */
  const switchToRawSource = () => {
    const rawStream = stream.value
    const rawTrack = rawStream?.getVideoTracks()[0] || null
    if (!rawStream || !rawTrack || rawTrack.readyState !== 'live') {
      scheduleCaptureRecovery()
      return
    }
    rawTrack.contentHint = 'motion'
    const previousPipeline = orientationStream
    orientationStream = null
    localOutput = rawStream

    if (previewing.value) {
      previewStream.value = rawStream
      previousPipeline?.dispose()
      return
    }

    const userId = options.getUserId()
    if (userId) options.setUserStream(userId, rawStream)
    if (producer.value) {
      void replacePublishedTrack(producer.value, rawTrack)
        .catch(() => {
          scheduleCaptureRecovery()
        })
        .finally(() => { previousPipeline?.dispose() })
    } else {
      previousPipeline?.dispose()
    }
  }

  /** Cycles the camera rotation by 90 degrees and applies it to the live capture. */
  const rotate = (): CameraRotation => {
    rotation.value = normalizeCameraRotation(rotation.value + 90)
    // Persist live adjustments, but keep first-run changes pending until the user confirms.
    if (hasConfiguredCameraRotation()) saveCameraRotation(rotation.value)

    if (options.isDriveChannel()) {
      orientationStream?.setRotation(rotation.value)
      return rotation.value
    }

    if (rotation.value === 0) {
      switchToRawSource()
    } else if (orientationStream) {
      orientationStream.setRotation(rotation.value)
    } else {
      ensureOrientationPipeline()
    }
    return rotation.value
  }

  /**
   * Applies a live voice-camera quality preset: the raw camera is re-constrained to the chosen
   * resolution/FPS and the canvas pipeline updates its output caps/FPS in place, keeping the
   * published producer track alive (no black frame / reconnect).
   */
  const applyQuality = async (preference: CameraStreamPreference): Promise<void> => {
    if (options.isDriveChannel()) return
    const captureTrack = stream.value?.getVideoTracks()[0] || null
    if (captureTrack) {
      await applyVoiceCameraTrackPreference(captureTrack, preference)
    }
    orientationStream?.setQuality({
      frameRate: preference.fps,
      maxOutputSide: 0,
      maxOutputShortSide: getVoiceCameraResolutionShortSide(preference.resolution) ?? 0
    })
  }

  return {
    producer,
    stream,
    error,
    starting,
    cameraChoices,
    chooseCamera,
    detached,
    rotation,
    previewing,
    previewStream,
    cleanup,
    detach,
    resume,
    start,
    stop,
    confirmRotation,
    cancelRotation,
    rotate,
    applyQuality
  }
}
