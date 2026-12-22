import type {
  CameraWorkerCanvasFrame,
  CameraWorkerInboundMessage,
  CameraWorkerOutboundMessage
} from './cameraOrientationWorkerProtocol'

export type CameraRotation = 0 | 90 | 180 | 270
export type DeviceOrientation = 'portrait' | 'landscape'

const MAX_OUTPUT_SIDE = 640
const MAX_IN_FLIGHT_CANVAS_FRAMES = 2
const ROTATION_STORAGE_KEY = 'roguecord.driveCameraRotation'
const CONFIGURED_STORAGE_KEY = 'roguecord.driveCameraRotationConfigured'
const CONFIGURED_ORIENTATION_KEY = 'roguecord.driveCameraRotationOrientation'

const readStorage = (key: string): string | null => {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage.getItem(key)
  } catch (_error) {
    return null
  }
}

const writeStorage = (key: string, value: string): void => {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(key, value)
  } catch (_error) {
    // Storage can be unavailable (private browsing or disabled cookies); the orientation then
    // only lasts for the current session.
  }
}

const removeStorage = (key: string): void => {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(key)
  } catch (_error) {
    // no-op
  }
}

/**
 * The current physical orientation of the display, or null when it cannot be determined.
 *
 * The camera rotation the user picks is only correct for the orientation it was chosen in, so the
 * confirmed rotation is remembered per orientation and the preview is shown again when the device
 * is turned (or when no orientation was recorded).
 */
export const getScreenOrientation = (): DeviceOrientation | null => {
  if (typeof screen !== 'undefined' && screen.orientation && typeof screen.orientation.type === 'string' && screen.orientation.type) {
    return screen.orientation.type.startsWith('portrait') ? 'portrait' : 'landscape'
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(orientation: portrait)').matches ? 'portrait' : 'landscape'
  }
  return null
}

/** Snaps arbitrary degrees to the nearest quarter turn used by the camera pipeline. */
export const normalizeCameraRotation = (degrees: number): CameraRotation => {
  if (!Number.isFinite(degrees)) return 0
  return ((((Math.round(degrees / 90) * 90) % 360) + 360) % 360) as CameraRotation
}

export const loadCameraRotation = (): CameraRotation =>
  normalizeCameraRotation(Number(readStorage(ROTATION_STORAGE_KEY)) || 0)

export const saveCameraRotation = (rotation: CameraRotation): void => {
  writeStorage(ROTATION_STORAGE_KEY, String(normalizeCameraRotation(rotation)))
}

/** Whether the user already confirmed the camera orientation for the current screen orientation. */
export const hasConfiguredCameraRotation = (): boolean => {
  if (readStorage(CONFIGURED_STORAGE_KEY) !== 'true') return false
  const current = getScreenOrientation()
  // No orientation information is available (headless/test environments): trust the stored value.
  if (!current) return true
  const configured = readStorage(CONFIGURED_ORIENTATION_KEY)
  // Configurations saved before orientation tracking, or confirmed in a different orientation, no
  // longer apply: the rotation the user chose may now be sideways, so show the preview again.
  return configured === current
}

export const markCameraRotationConfigured = (): void => {
  writeStorage(CONFIGURED_STORAGE_KEY, 'true')
  const current = getScreenOrientation()
  if (current) writeStorage(CONFIGURED_ORIENTATION_KEY, current)
  else removeStorage(CONFIGURED_ORIENTATION_KEY)
}

export const subscribeOrientationChange = (listener: () => void): (() => void) => {
  const handler = () => listener()
  const orientation = typeof screen !== 'undefined' ? screen.orientation : undefined
  orientation?.addEventListener?.('change', handler)
  window.addEventListener('orientationchange', handler)
  window.addEventListener('resize', handler)
  return () => {
    orientation?.removeEventListener?.('change', handler)
    window.removeEventListener('orientationchange', handler)
    window.removeEventListener('resize', handler)
  }
}

export type CameraPipelineQuality = {
  frameRate?: number
  /** Legacy maximum output long-side cap (used by the low-bandwidth drive camera). */
  maxOutputSide?: number
  /** Maximum output short-side cap (e.g. 1080 for 1080p in either orientation); 0 disables the cap. */
  maxOutputShortSide?: number
}

export type OrientationAwareStream = {
  stream: MediaStream
  setRotation: (rotation: CameraRotation) => void
  /** Updates output FPS and resolution caps without replacing the published canvas track. */
  setQuality: (quality: CameraPipelineQuality) => void
  refresh: () => void
  /** Swaps in a fresh camera stream (after the previous capture ended) without dropping the output. */
  replaceSource: (source: MediaStream) => void
  dispose: () => void
}

export type CameraPipelineMode = 'worker' | 'canvas-worker' | 'main-thread'

export type CameraPipelineFallback = {
  mode: CameraPipelineMode
  previousMode: CameraPipelineMode
  stream: MediaStream
  track: MediaStreamTrack | null
}

export type OrientationAwareStreamOptions = CameraPipelineQuality & {
  rotation?: CameraRotation
  /** Called after a failed pipeline was replaced by the next available backend. */
  onFallback?: (fallback: CameraPipelineFallback) => void
  /** Called when every pipeline backend failed and no fallback is available. */
  onFatal?: (error: unknown) => void
}

type TrackProcessorLike = {
  readable: ReadableStream<VideoFrame>
}

type ResolvedPipelineOptions = {
  frameRate: number
  maxOutputSide: number
  maxOutputShortSide: number
  rotation: CameraRotation
}

const resolvePipelineOptions = (
  options: CameraPipelineQuality & { rotation?: CameraRotation }
): ResolvedPipelineOptions => {
  const frameRate = options.frameRate && options.frameRate > 0 ? options.frameRate : 20
  const hasExplicitOutputCap = options.maxOutputSide !== undefined || options.maxOutputShortSide !== undefined
  const maxOutputSide = hasExplicitOutputCap
    ? (options.maxOutputSide && options.maxOutputSide > 0 ? options.maxOutputSide : 0)
    : MAX_OUTPUT_SIDE
  const maxOutputShortSide = options.maxOutputShortSide && options.maxOutputShortSide > 0 ? options.maxOutputShortSide : 0
  return {
    frameRate,
    maxOutputSide,
    maxOutputShortSide,
    rotation: normalizeCameraRotation(options.rotation ?? loadCameraRotation())
  }
}

type TrackGeneratorLike = {
  track: MediaStreamTrack
  writable: WritableStream<VideoFrame>
}

type TrackProcessorCtor = new (init: { track: MediaStreamTrack }) => TrackProcessorLike

const createTrackProcessor = (track: MediaStreamTrack): TrackProcessorLike | null => {
  if (track.readyState !== 'live') return null
  const Processor = (globalThis as unknown as { MediaStreamTrackProcessor?: TrackProcessorCtor }).MediaStreamTrackProcessor
  if (typeof Processor !== 'function') return null
  try {
    const processor = new Processor({ track })
    if (!processor?.readable) return null
    return processor
  } catch (_error) {
    return null
  }
}

const createTrackGenerator = (): TrackGeneratorLike | null => {
  const globals = globalThis as unknown as {
    MediaStreamTrackGenerator?: new (init: { kind: 'video' }) => MediaStreamTrack & { writable?: WritableStream<VideoFrame> }
    VideoTrackGenerator?: new () => { track?: MediaStreamTrack; writable?: WritableStream<VideoFrame> }
  }
  if (typeof globals.MediaStreamTrackGenerator === 'function') {
    try {
      const generator = new globals.MediaStreamTrackGenerator({ kind: 'video' })
      if (generator?.writable && typeof generator.stop === 'function') {
        return { track: generator, writable: generator.writable }
      }
    } catch (_error) {
      // Try the newer VideoTrackGenerator constructor below.
    }
  }
  if (typeof globals.VideoTrackGenerator === 'function') {
    try {
      const generator = new globals.VideoTrackGenerator()
      if (generator?.track && generator?.writable) {
        return { track: generator.track, writable: generator.writable }
      }
    } catch (_error) {
      // Neither generator API is usable in this environment.
    }
  }
  return null
}

const canUseCameraWorker = (): boolean =>
  typeof window !== 'undefined'
  && typeof Worker !== 'undefined'
  && typeof OffscreenCanvas !== 'undefined'
  && typeof VideoFrame !== 'undefined'

const createCameraOrientationWorker = (): Worker | null => {
  try {
    return new Worker(new URL('../workers/cameraOrientationWorker.ts', import.meta.url), {
      type: 'module',
      name: 'camera-orientation'
    })
  } catch (_error) {
    return null
  }
}

/**
 * Worker-backed camera pipeline: MediaStreamTrackProcessor reads raw camera frames, a dedicated
 * worker rotates/scales/throttles them on an OffscreenCanvas (independent of main-thread rAF /
 * requestVideoFrameCallback throttling while the tab is in the background), and the main thread
 * only forwards the finished VideoFrames into a MediaStreamTrackGenerator track.
 */
const createWorkerOrientationStream = (
  source: MediaStream,
  options: CameraPipelineQuality & { rotation?: CameraRotation } = {},
  onFatal: (error: unknown) => void = () => {}
): OrientationAwareStream | null => {
  if (!canUseCameraWorker()) return null
  const sourceTrack = source.getVideoTracks()[0]
  if (!sourceTrack || sourceTrack.readyState !== 'live') return null
  const generator = createTrackGenerator()
  if (!generator) return null

  const worker = createCameraOrientationWorker()
  if (!worker) return null

  let { frameRate, maxOutputSide, maxOutputShortSide, rotation } = resolvePipelineOptions(options)

  const outputTrack = generator.track
  try { outputTrack.contentHint = 'motion' } catch (_error) { /* no-op */ }
  const output = new MediaStream([outputTrack])
  const writer = generator.writable.getWriter()
  let disposed = false
  let constructed = false
  let fatalReported = false
  let writing = false
  let writerErrored = false
  let pendingFrame: VideoFrame | null = null

  const closeFrame = (frame: VideoFrame | null) => {
    if (!frame) return
    try { frame.close() } catch (_error) { /* no-op */ }
  }

  const reportFatal = (cause: unknown) => {
    if (disposed || fatalReported) return
    fatalReported = true
    onFatal(cause)
  }

  const removeWorkerListeners = () => {
    worker.removeEventListener('message', onWorkerMessage)
    worker.removeEventListener('error', onWorkerError)
    worker.removeEventListener('messageerror', onWorkerMessageError)
  }

  const postWorkerMessage = (message: CameraWorkerInboundMessage, transfer?: Transferable[]): boolean => {
    if (disposed) return false
    try {
      if (transfer) worker.postMessage(message, transfer)
      else worker.postMessage(message)
      return true
    } catch (_error) {
      return false
    }
  }

  const postControl = (message: CameraWorkerInboundMessage, transfer?: Transferable[]) => {
    if (disposed) return
    if (postWorkerMessage(message, transfer)) return
    if (constructed) {
      reportFatal(new Error('Camera orientation worker channel closed'))
    }
  }

  const sendAck = () => {
    postControl({ type: 'ack' })
  }

  const flushFrames = async () => {
    if (writing) return
    writing = true
    try {
      while (!disposed && pendingFrame) {
        const frame = pendingFrame
        pendingFrame = null
        if (!writerErrored) {
          try {
            await writer.write(frame)
          } catch (error) {
            writerErrored = true
            closeFrame(frame)
            reportFatal(error)
            continue
          }
        }
        closeFrame(frame)
        sendAck()
      }
    } finally {
      writing = false
    }
  }

  const workerErrorMessage = (message: { message?: string }) =>
    new Error(message.message || 'Camera orientation worker error')

  const onWorkerMessage = (event: MessageEvent<CameraWorkerOutboundMessage>) => {
    const message = event.data
    if (!message || typeof message !== 'object') return
    if (message.type === 'ready') return
    if (message.type === 'error') {
      reportFatal(workerErrorMessage(message))
      return
    }
    if (message.type === 'frame') {
      const frame = message.frame
      if (disposed || !frame) {
        closeFrame(frame)
        sendAck()
        return
      }
      if (pendingFrame) {
        closeFrame(pendingFrame)
        sendAck()
      }
      pendingFrame = frame
      void flushFrames()
      return
    }
  }

  const onWorkerError = (event: Event) => {
    const errorEvent = event as ErrorEvent
    reportFatal(errorEvent.error ?? errorEvent.message ?? event)
  }

  const onWorkerMessageError = (event: MessageEvent) => {
    reportFatal(event)
  }

  worker.addEventListener('message', onWorkerMessage)
  worker.addEventListener('error', onWorkerError)
  worker.addEventListener('messageerror', onWorkerMessageError)

  const configurePosted = postWorkerMessage({
    type: 'configure',
    config: {
      rotation,
      frameRate,
      maxOutputSide,
      maxOutputShortSide
    }
  })
  const attachTrack = (track: MediaStreamTrack): boolean => {
    const processor = createTrackProcessor(track)
    if (!processor) return false
    return postWorkerMessage({ type: 'attach', stream: processor.readable }, [processor.readable as unknown as Transferable])
  }
  if (!configurePosted || !attachTrack(sourceTrack)) {
    removeWorkerListeners()
    try { worker.terminate() } catch (_error) { /* no-op */ }
    closeFrame(pendingFrame)
    pendingFrame = null
    try { void writer.close().catch(() => { /* no-op */ }) } catch (_error) { /* no-op */ }
    for (const track of output.getTracks()) {
      try { track.stop() } catch (_error) { /* no-op */ }
    }
    return null
  }
  constructed = true

  return {
    stream: output,
    setRotation: (next: CameraRotation) => {
      rotation = normalizeCameraRotation(next)
      postControl({ type: 'setRotation', rotation })
    },
    setQuality: (quality: CameraPipelineQuality) => {
      if (typeof quality.frameRate === 'number' && quality.frameRate > 0) {
        frameRate = quality.frameRate
      }
      if (typeof quality.maxOutputSide === 'number') {
        maxOutputSide = quality.maxOutputSide > 0 ? quality.maxOutputSide : 0
      }
      if (typeof quality.maxOutputShortSide === 'number') {
        maxOutputShortSide = quality.maxOutputShortSide > 0 ? quality.maxOutputShortSide : 0
      }
      postControl({
        type: 'setQuality',
        quality: { frameRate, maxOutputSide, maxOutputShortSide }
      })
    },
    refresh: () => {
      postControl({ type: 'refresh' })
    },
    replaceSource: (next: MediaStream) => {
      if (disposed) return
      const nextTrack = next.getVideoTracks()[0]
      if (!nextTrack) return
      if (!attachTrack(nextTrack)) {
        reportFatal(new Error('Failed to attach the replacement camera source'))
      }
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      removeWorkerListeners()
      closeFrame(pendingFrame)
      pendingFrame = null
      try { worker.postMessage({ type: 'dispose' } as CameraWorkerInboundMessage) } catch (_error) { /* no-op */ }
      try { worker.terminate() } catch (_error) { /* no-op */ }
      try { void writer.close().catch(() => { /* no-op */ }) } catch (_error) { /* no-op */ }
      for (const track of output.getTracks()) {
        try { track.stop() } catch (_error) { /* no-op */ }
      }
    }
  }
}

const canUseCanvasWorker = (): boolean => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (typeof HTMLCanvasElement === 'undefined' || typeof HTMLVideoElement === 'undefined') return false
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return false
  if (typeof document.createElement !== 'function' || !document.body) return false
  if (typeof HTMLCanvasElement.prototype.captureStream !== 'function') return false
  if (typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== 'function') return false
  return typeof createImageBitmap === 'function' || typeof VideoFrame !== 'undefined'
}

/**
 * OffscreenCanvas worker fallback for browsers without MediaStreamTrackProcessor/Generator
 * (Firefox, Safari 16.4-17, WebKitGTK): the main thread snapshots the hidden video element at the
 * target cadence, transfers each frame to the worker, and the worker rotates/scales it directly
 * onto a transferred canvas whose captureStream track is published.
 */
const createCanvasWorkerOrientationStream = (
  source: MediaStream,
  options: CameraPipelineQuality & { rotation?: CameraRotation } = {},
  onFatal: (error: unknown) => void = () => {}
): OrientationAwareStream | null => {
  if (!canUseCanvasWorker()) return null
  const sourceTrack = source.getVideoTracks()[0]
  if (!sourceTrack || sourceTrack.readyState !== 'live') return null
  const worker = createCameraOrientationWorker()
  if (!worker) return null
  const canvas = document.createElement('canvas')
  if (typeof canvas.captureStream !== 'function' || typeof canvas.transferControlToOffscreen !== 'function') {
    try { worker.terminate() } catch (_error) { /* no-op */ }
    return null
  }

  let { frameRate, maxOutputSide, maxOutputShortSide, rotation } = resolvePipelineOptions(options)
  let video: HTMLVideoElement | null = null
  let output: MediaStream | null = null
  let offscreen: OffscreenCanvas | null = null
  let disposed = false
  let fatalReported = false
  let inFlightFrames = 0

  const stopTracks = (stream: MediaStream | null) => {
    if (!stream) return
    for (const track of stream.getTracks()) {
      try { track.stop() } catch (_error) { /* no-op */ }
    }
  }
  const cleanupVideo = (element: HTMLVideoElement | null) => {
    if (!element) return
    try { element.pause() } catch (_error) { /* no-op */ }
    try { element.srcObject = null } catch (_error) { /* no-op */ }
    try { element.remove() } catch (_error) { /* no-op */ }
  }
  const reportFatal = (cause: unknown) => {
    if (disposed || fatalReported) return
    fatalReported = true
    onFatal(cause)
  }
  const releaseInFlight = () => {
    if (inFlightFrames > 0) inFlightFrames -= 1
  }
  const workerErrorMessage = (message: { message?: string }) =>
    new Error(message.message || 'Camera orientation worker error')
  const onWorkerMessage = (event: MessageEvent<CameraWorkerOutboundMessage>) => {
    const message = event.data
    if (!message || typeof message !== 'object') return
    if (message.type === 'ack') {
      releaseInFlight()
      return
    }
    if (message.type === 'ready') return
    if (message.type === 'error') {
      reportFatal(workerErrorMessage(message))
    }
  }
  const onWorkerError = (event: Event) => {
    const errorEvent = event as ErrorEvent
    reportFatal(errorEvent.error ?? errorEvent.message ?? event)
  }
  const onWorkerMessageError = (event: MessageEvent) => {
    reportFatal(event)
  }
  const removeWorkerListeners = () => {
    worker.removeEventListener('message', onWorkerMessage)
    worker.removeEventListener('error', onWorkerError)
    worker.removeEventListener('messageerror', onWorkerMessageError)
  }
  const postControl = (message: CameraWorkerInboundMessage, transfer?: Transferable[]) => {
    if (disposed) return
    try {
      if (transfer) worker.postMessage(message, transfer)
      else worker.postMessage(message)
    } catch (error) {
      reportFatal(error)
    }
  }
  const cleanupFailedStart = () => {
    cleanupVideo(video)
    stopTracks(output)
    removeWorkerListeners()
    try { worker.terminate() } catch (_error) { /* no-op */ }
  }
  worker.addEventListener('message', onWorkerMessage)
  worker.addEventListener('error', onWorkerError)
  worker.addEventListener('messageerror', onWorkerMessageError)

  try {
    const element = document.createElement('video')
    video = element
    element.muted = true
    element.autoplay = true
    element.playsInline = true
    element.setAttribute('playsinline', 'true')
    element.srcObject = source
    Object.assign(element.style, {
      position: 'fixed', left: '-9999px', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none'
    })
    document.body.appendChild(element)
    void element.play().catch(() => { /* autoplay of a muted camera stream may still be rejected */ })
    output = canvas.captureStream(Math.max(60, frameRate))
    // The canvas has no 2D context yet, so control can be transferred; the worker draws to it.
    offscreen = canvas.transferControlToOffscreen()
  } catch (_error) {
    cleanupFailedStart()
    return null
  }
  if (!video || !output || !offscreen) {
    cleanupFailedStart()
    return null
  }

  const videoElement = video
  const outputStream = output
  const offscreenCanvas = offscreen
  const attachMessage: CameraWorkerInboundMessage = {
    type: 'attachCanvas',
    canvas: offscreenCanvas,
    config: { rotation, frameRate, maxOutputSide, maxOutputShortSide }
  }
  try {
    worker.postMessage(attachMessage, [offscreenCanvas as unknown as Transferable])
  } catch (_error) {
    cleanupFailedStart()
    return null
  }
  for (const track of outputStream.getVideoTracks()) {
    try { track.contentHint = 'motion' } catch (_error) { /* no-op */ }
  }

  let captureGeneration = 0
  let frameIntervalMs = Math.max(1, Math.round(1000 / frameRate))
  let nextDrawAt = 0
  let timeout: ReturnType<typeof setTimeout> | null = null
  let watchdog: ReturnType<typeof setTimeout> | null = null
  let pendingFrameCallback = false
  let frameCallbackHandle: number | null = null
  let frameSourceMode: 'bitmap' | 'videoFrame' = typeof createImageBitmap === 'function' ? 'bitmap' : 'videoFrame'
  let frameSourceFallbackUsed = false
  let useVideoFrameCallback = typeof videoElement.requestVideoFrameCallback === 'function'

  const clearWatchdog = () => {
    if (watchdog !== null) { clearTimeout(watchdog); watchdog = null }
  }

  const cancelPendingFrame = () => {
    if (frameCallbackHandle !== null && typeof videoElement.cancelVideoFrameCallback === 'function') {
      try { videoElement.cancelVideoFrameCallback(frameCallbackHandle) } catch (_error) { /* no-op */ }
    }
    frameCallbackHandle = null
    pendingFrameCallback = false
  }

  const closeCanvasFrame = (frame: CameraWorkerCanvasFrame) => {
    try { frame.close() } catch (_error) { /* no-op */ }
  }

  const switchFrameSourceMode = (next: 'bitmap' | 'videoFrame'): void => {
    if (frameSourceFallbackUsed || frameSourceMode === next) return
    if (next === 'bitmap' && typeof createImageBitmap !== 'function') return
    if (next === 'videoFrame' && typeof VideoFrame === 'undefined') return
    frameSourceMode = next
    frameSourceFallbackUsed = true
  }

  const sendCanvasFrame = (frame: CameraWorkerCanvasFrame, generation: number) => {
    if (disposed || generation !== captureGeneration) {
      closeCanvasFrame(frame)
      releaseInFlight()
      return
    }
    const message: CameraWorkerInboundMessage = { type: 'canvasFrame', frame }
    try {
      worker.postMessage(message, [frame as unknown as Transferable])
    } catch (error) {
      closeCanvasFrame(frame)
      releaseInFlight()
      reportFatal(error)
    }
  }

  const captureFrame = (generation: number) => {
    if (disposed || inFlightFrames >= MAX_IN_FLIGHT_CANVAS_FRAMES) return
    if (videoElement.readyState < 2 || videoElement.videoWidth <= 0 || videoElement.videoHeight <= 0) return
    inFlightFrames += 1
    if (frameSourceMode === 'videoFrame') {
      let frame: VideoFrame
      try {
        frame = new VideoFrame(videoElement, { timestamp: Math.max(1, Math.round(performance.now() * 1000)) })
      } catch (_error) {
        releaseInFlight()
        switchFrameSourceMode('bitmap')
        return
      }
      sendCanvasFrame(frame, generation)
      return
    }
    let pendingBitmap: Promise<ImageBitmap>
    try {
      pendingBitmap = createImageBitmap(videoElement)
    } catch (_error) {
      releaseInFlight()
      switchFrameSourceMode('videoFrame')
      return
    }
    void pendingBitmap.then(
      (bitmap) => { sendCanvasFrame(bitmap, generation) },
      () => {
        releaseInFlight()
        if (!disposed) switchFrameSourceMode('videoFrame')
      }
    )
  }

  const scheduleTimer = () => {
    if (disposed || timeout !== null) return
    timeout = setTimeout(() => {
      timeout = null
      if (disposed) return
      if (videoElement.readyState >= 2 && videoElement.videoWidth > 0 && videoElement.videoHeight > 0 && inFlightFrames < MAX_IN_FLIGHT_CANVAS_FRAMES) {
        captureFrame(captureGeneration)
      }
      scheduleTimer()
    }, frameIntervalMs)
  }

  const schedule = () => {
    if (disposed) return
    if (!useVideoFrameCallback) {
      scheduleTimer()
      return
    }
    if (!pendingFrameCallback) {
      pendingFrameCallback = true
      try {
        frameCallbackHandle = videoElement.requestVideoFrameCallback((now) => {
          frameCallbackHandle = null
          pendingFrameCallback = false
          clearWatchdog()
          if (disposed) return
          if (now >= nextDrawAt && inFlightFrames < MAX_IN_FLIGHT_CANVAS_FRAMES) {
            nextDrawAt += frameIntervalMs
            if (nextDrawAt <= now) nextDrawAt = now + frameIntervalMs
            captureFrame(captureGeneration)
          }
          schedule()
        })
      } catch (_error) {
        pendingFrameCallback = false
        frameCallbackHandle = null
        useVideoFrameCallback = false
        scheduleTimer()
        return
      }
    }
    // Watchdog: frame callbacks stop when the source ends (screen lock, camera reclaimed). Keep a
    // frame flowing so the published canvas track never freezes and a replaced source resumes.
    if (watchdog === null) {
      watchdog = setTimeout(() => {
        watchdog = null
        if (disposed) return
        cancelPendingFrame()
        if (videoElement.readyState >= 2 && videoElement.videoWidth > 0 && videoElement.videoHeight > 0 && inFlightFrames < MAX_IN_FLIGHT_CANVAS_FRAMES) {
          nextDrawAt = 0
          captureFrame(captureGeneration)
        }
        schedule()
      }, Math.max(1000, frameIntervalMs * 4))
    }
  }

  schedule()

  return {
    stream: outputStream,
    setRotation: (next: CameraRotation) => {
      if (disposed) return
      rotation = normalizeCameraRotation(next)
      nextDrawAt = 0
      postControl({ type: 'setRotation', rotation })
      schedule()
    },
    setQuality: (quality: CameraPipelineQuality) => {
      if (typeof quality.frameRate === 'number' && quality.frameRate > 0) {
        frameRate = quality.frameRate
        frameIntervalMs = Math.max(1, Math.round(1000 / frameRate))
        nextDrawAt = 0
        if (timeout !== null) { clearTimeout(timeout); timeout = null }
      }
      if (typeof quality.maxOutputSide === 'number') {
        maxOutputSide = quality.maxOutputSide > 0 ? quality.maxOutputSide : 0
      }
      if (typeof quality.maxOutputShortSide === 'number') {
        maxOutputShortSide = quality.maxOutputShortSide > 0 ? quality.maxOutputShortSide : 0
      }
      postControl({
        type: 'setQuality',
        quality: { frameRate, maxOutputSide, maxOutputShortSide }
      })
      schedule()
    },
    refresh: () => {
      if (disposed) return
      nextDrawAt = 0
      postControl({ type: 'refresh' })
      schedule()
    },
    replaceSource: (next: MediaStream) => {
      if (disposed) return
      captureGeneration += 1
      videoElement.srcObject = next
      void videoElement.play().catch(() => { /* autoplay of a muted camera stream may still be rejected */ })
      nextDrawAt = 0
      cancelPendingFrame()
      if (timeout !== null) { clearTimeout(timeout); timeout = null }
      schedule()
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      captureGeneration += 1
      if (timeout !== null) { clearTimeout(timeout); timeout = null }
      clearWatchdog()
      cancelPendingFrame()
      cleanupVideo(videoElement)
      removeWorkerListeners()
      inFlightFrames = 0
      try { worker.postMessage({ type: 'dispose' } as CameraWorkerInboundMessage) } catch (_error) { /* no-op */ }
      try { worker.terminate() } catch (_error) { /* no-op */ }
      stopTracks(outputStream)
    }
  }
}

const PIPELINE_MODE_ORDER: CameraPipelineMode[] = ['worker', 'canvas-worker', 'main-thread']

const createPipelineForMode = (
  mode: CameraPipelineMode,
  source: MediaStream,
  options: CameraPipelineQuality & { rotation?: CameraRotation },
  onFatal: (error: unknown) => void
): OrientationAwareStream | null => {
  switch (mode) {
    case 'worker':
      return createWorkerOrientationStream(source, options, onFatal)
    case 'canvas-worker':
      return createCanvasWorkerOrientationStream(source, options, onFatal)
    case 'main-thread':
      return createMainThreadOrientationStream(source, options, onFatal)
  }
}

/**
 * Wraps a raw camera stream in a rotation/quality pipeline.
 *
 * The browser already delivers camera frames in the orientation of the display, so no automatic
 * correction is guessed here. The user picks a rotation once (first-run preview) and the pipeline
 * bakes it into the encoded frames, so the live view, the recording and every remote viewer stay
 * consistent. When the device rotates, the frame shape changes and the pipeline adapts while keeping
 * the chosen rotation. Prefers a Web Worker (keeps frames flowing when the tab is backgrounded),
 * falls back to a Worker + OffscreenCanvas canvas pipeline on browsers without
 * MediaStreamTrackProcessor/Generator, and finally to the main-thread canvas pipeline. A fatal
 * backend failure walks down that fallback chain once per backend so a dead worker never freezes the
 * published track.
 */
export const createOrientationAwareStream = (
  source: MediaStream,
  options: OrientationAwareStreamOptions = {}
): OrientationAwareStream | null => {
  const sourceTrack = source.getVideoTracks()[0]
  if (!sourceTrack || sourceTrack.readyState !== 'live') return null

  const resolved = resolvePipelineOptions(options)
  const state = {
    frameRate: resolved.frameRate,
    maxOutputSide: resolved.maxOutputSide,
    maxOutputShortSide: resolved.maxOutputShortSide,
    rotation: resolved.rotation
  }
  const attemptedModes = new Set<CameraPipelineMode>()
  let active: { mode: CameraPipelineMode; pipeline: OrientationAwareStream } | null = null
  let stableStream: MediaStream | null = null
  let activeTrack: MediaStreamTrack | null = null
  let disposed = false
  let creatingMode: CameraPipelineMode | null = null
  let creationFatal = false

  const currentOptions = () => ({ ...state })
  const canMutateStable = (stream: MediaStream | null): stream is MediaStream =>
    Boolean(stream && typeof stream.addTrack === 'function' && typeof stream.removeTrack === 'function')
  const getStream = (): MediaStream => stableStream ?? active?.pipeline.stream ?? source
  const createStableStream = (track: MediaStreamTrack | null): MediaStream | null => {
    if (!track) return null
    try {
      return new MediaStream([track])
    } catch (_error) {
      return null
    }
  }

  const createCandidate = (mode: CameraPipelineMode): OrientationAwareStream | null => {
    attemptedModes.add(mode)
    creatingMode = mode
    creationFatal = false
    let pipeline: OrientationAwareStream | null = null
    try {
      pipeline = createPipelineForMode(mode, source, currentOptions(), (error) => {
        if (!active && creatingMode === mode) {
          creationFatal = true
          return
        }
        handlePipelineFatal(mode, error)
      })
    } catch (_error) {
      pipeline = null
    } finally {
      creatingMode = null
    }
    if (pipeline && creationFatal) {
      try { pipeline.dispose() } catch (_error) { /* no-op */ }
      pipeline = null
    }
    return pipeline
  }

  function handlePipelineFatal(failedMode: CameraPipelineMode, cause: unknown) {
    if (disposed || !active || active.mode !== failedMode) return
    const failed = active.pipeline
    active = null

    let next: { mode: CameraPipelineMode; pipeline: OrientationAwareStream } | null = null
    for (const mode of PIPELINE_MODE_ORDER) {
      if (attemptedModes.has(mode)) continue
      const candidate = createCandidate(mode)
      if (candidate) {
        next = { mode, pipeline: candidate }
        break
      }
    }

    if (!next) {
      activeTrack = null
      try { failed.dispose() } catch (_error) { /* no-op */ }
      stableStream = null
      if (!disposed) options.onFatal?.(cause)
      return
    }

    const nextTrack = next.pipeline.stream.getVideoTracks()[0] ?? null
    if (!stableStream) {
      stableStream = createStableStream(nextTrack) ?? next.pipeline.stream
    } else if (canMutateStable(stableStream)) {
      let added = !nextTrack
      if (nextTrack) {
        try {
          stableStream.addTrack(nextTrack)
          added = true
        } catch (_error) {
          added = false
        }
      }
      if (added) {
        if (activeTrack && activeTrack !== nextTrack) {
          try { stableStream.removeTrack(activeTrack) } catch (_error) { /* no-op */ }
        }
      } else {
        stableStream = next.pipeline.stream
      }
    } else {
      stableStream = next.pipeline.stream
    }
    activeTrack = nextTrack
    active = next
    try { failed.dispose() } catch (_error) { /* no-op */ }
    if (!disposed) {
      options.onFallback?.({
        mode: next.mode,
        previousMode: failedMode,
        stream: getStream(),
        track: nextTrack
      })
    }
  }

  for (const mode of PIPELINE_MODE_ORDER) {
    const pipeline = createCandidate(mode)
    if (!pipeline) continue
    const track = pipeline.stream.getVideoTracks()[0] ?? null
    stableStream = createStableStream(track) ?? pipeline.stream
    activeTrack = track
    active = { mode, pipeline }
    break
  }
  if (!active) return null

  return {
    get stream() {
      return getStream()
    },
    setRotation: (next: CameraRotation) => {
      if (disposed) return
      state.rotation = normalizeCameraRotation(next)
      active?.pipeline.setRotation(state.rotation)
    },
    setQuality: (quality: CameraPipelineQuality) => {
      if (disposed) return
      if (typeof quality.frameRate === 'number' && quality.frameRate > 0) {
        state.frameRate = quality.frameRate
      }
      if (typeof quality.maxOutputSide === 'number') {
        state.maxOutputSide = quality.maxOutputSide > 0 ? quality.maxOutputSide : 0
      }
      if (typeof quality.maxOutputShortSide === 'number') {
        state.maxOutputShortSide = quality.maxOutputShortSide > 0 ? quality.maxOutputShortSide : 0
      }
      active?.pipeline.setQuality({ ...state })
    },
    refresh: () => {
      if (!disposed) active?.pipeline.refresh()
    },
    replaceSource: (next: MediaStream) => {
      if (disposed) return
      // A later fallback must start from this camera, not from the ended one.
      source = next
      active?.pipeline.replaceSource(next)
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      const current = active?.pipeline ?? null
      active = null
      try { current?.dispose() } catch (_error) { /* no-op */ }
      const stable = stableStream
      stableStream = null
      activeTrack = null
      if (stable) {
        for (const track of stable.getTracks()) {
          try { track.stop() } catch (_error) { /* no-op */ }
        }
      }
    }
  }
}

const createMainThreadOrientationStream = (
  source: MediaStream,
  options: CameraPipelineQuality & { rotation?: CameraRotation } = {},
  onFatal: (error: unknown) => void = () => {}
): OrientationAwareStream | null => {
  // Non-browser environments (SSR/tests) cannot run the canvas pipeline; callers fall back to the raw track.
  if (typeof document === 'undefined' || typeof HTMLCanvasElement === 'undefined' || !document.body) return null
  const canvas = document.createElement('canvas')
  if (typeof canvas.captureStream !== 'function') return null

  let { frameRate, maxOutputSide, maxOutputShortSide, rotation } = resolvePipelineOptions(options)
  let context: CanvasRenderingContext2D | null = null
  try {
    context = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' })
  } catch (_error) {
    context = null
  }
  if (!context) return null

  const video = document.createElement('video')
  video.muted = true
  video.autoplay = true
  video.playsInline = true
  video.setAttribute('playsinline', 'true')
  video.srcObject = source
  Object.assign(video.style, {
    position: 'fixed', left: '-9999px', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none'
  })
  document.body.appendChild(video)
  const cleanupVideo = () => {
    try { video.pause() } catch (_error) { /* no-op */ }
    try { video.srcObject = null } catch (_error) { /* no-op */ }
    try { video.remove() } catch (_error) { /* no-op */ }
  }

  // Capture at the highest supported output rate and throttle drawing in schedule(): the manual
  // draw loop controls the real FPS, so quality changes can adjust 15/24/30/60 FPS live without
  // replacing the producer's track.
  let output: MediaStream
  try {
    output = canvas.captureStream(Math.max(60, frameRate))
  } catch (_error) {
    cleanupVideo()
    return null
  }
  void video.play().catch(() => { /* autoplay of a muted camera stream may still be rejected */ })
  let disposed = false
  let fatalReported = false
  const reportFatal = (cause: unknown) => {
    if (disposed || fatalReported) return
    fatalReported = true
    onFatal(cause)
  }
  let dirty = true
  let currentRotation: CameraRotation = rotation
  let timeout: ReturnType<typeof setTimeout> | null = null
  let watchdog: ReturnType<typeof setTimeout> | null = null
  let pendingFrameCallback = false
  let frameCallbackHandle: number | null = null
  let frameIntervalMs = Math.max(1, Math.round(1000 / frameRate))
  let nextDrawAt = 0

  const clearWatchdog = () => {
    if (watchdog !== null) { clearTimeout(watchdog); watchdog = null }
  }

  const cancelPendingFrame = () => {
    const api = video as HTMLVideoElement & { cancelVideoFrameCallback?: (handle: number) => void }
    if (frameCallbackHandle !== null && typeof api.cancelVideoFrameCallback === 'function') {
      try { api.cancelVideoFrameCallback(frameCallbackHandle) } catch (_error) { /* no-op */ }
    }
    frameCallbackHandle = null
    pendingFrameCallback = false
  }

  const targetDimensions = () => {
    const rawWidth = video.videoWidth
    const rawHeight = video.videoHeight
    const rotatedWidth = rotation % 180 === 0 ? rawWidth : rawHeight
    const rotatedHeight = rotation % 180 === 0 ? rawHeight : rawWidth
    let scale = 1
    if (rotatedWidth > 0 && rotatedHeight > 0) {
      if (maxOutputShortSide > 0) {
        scale = Math.min(scale, maxOutputShortSide / Math.min(rotatedWidth, rotatedHeight))
      }
      if (maxOutputSide > 0) {
        scale = Math.min(scale, maxOutputSide / Math.max(rotatedWidth, rotatedHeight))
      }
    }
    return {
      rotation,
      width: Math.max(2, Math.round((rotatedWidth * scale) / 2) * 2),
      height: Math.max(2, Math.round((rotatedHeight * scale) / 2) * 2)
    }
  }

  const schedule = () => {
    if (disposed) return
    const videoWithCallback = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number) => void) => number
    }
    if (typeof videoWithCallback.requestVideoFrameCallback === 'function') {
      if (!pendingFrameCallback) {
        pendingFrameCallback = true
        frameCallbackHandle = videoWithCallback.requestVideoFrameCallback((now) => {
          frameCallbackHandle = null
          pendingFrameCallback = false
          clearWatchdog()
          if (disposed) return
          // requestVideoFrameCallback fires for every presented camera frame (often 30-60fps), but
          // the canvas is only captured at `frameRate`. Drawing the surplus frames wastes CPU/GPU
          // and heats mobile devices. Accumulate the schedule from the last target time (not the
          // actual draw time) so the rate averages out to `frameRate` even when the source frame
          // rate is not a multiple of it.
          if (now < nextDrawAt) {
            schedule()
            return
          }
          nextDrawAt += frameIntervalMs
          // If we fell far behind (e.g. the tab was suspended), do not burst-catch up.
          if (nextDrawAt <= now) nextDrawAt = now + frameIntervalMs
          drawFrame()
        })
      }
      // Watchdog: frame callbacks stop when the source ends (screen lock, camera reclaimed). Cancel
      // the stale request and keep drawing so the published track never freezes and a replaced
      // source resumes immediately.
      if (watchdog === null) {
        watchdog = setTimeout(() => {
          watchdog = null
          if (disposed) return
          cancelPendingFrame()
          drawFrame()
        }, Math.max(1000, frameIntervalMs * 4))
      }
    } else {
      timeout = setTimeout(drawFrame, frameIntervalMs)
    }
  }

  function drawFrame() {
    if (disposed) return
    try {
      if (context && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const dimensions = targetDimensions()
        if (dirty || canvas.width !== dimensions.width || canvas.height !== dimensions.height) {
          canvas.width = dimensions.width
          canvas.height = dimensions.height
          currentRotation = dimensions.rotation
          dirty = false
        }
        context.save()
        context.clearRect(0, 0, canvas.width, canvas.height)
        context.translate(canvas.width / 2, canvas.height / 2)
        context.rotate((currentRotation * Math.PI) / 180)
        if (currentRotation % 180 === 0) {
          context.drawImage(video, -canvas.width / 2, -canvas.height / 2, canvas.width, canvas.height)
        } else {
          context.drawImage(video, -canvas.height / 2, -canvas.width / 2, canvas.height, canvas.width)
        }
        context.restore()
      }
    } catch (error) {
      reportFatal(error)
      return
    }
    schedule()
  }

  // Chrome swaps the reported frame size when the device rotates; redraw immediately so the canvas
  // matches the new shape without waiting for the next orientation event.
  const onFrameResize = () => { dirty = true }
  video.addEventListener('resize', onFrameResize)

  for (const track of output.getVideoTracks()) track.contentHint = 'motion'
  const unsubscribe = subscribeOrientationChange(() => { dirty = true })
  schedule()

  return {
    stream: output,
    setRotation: (next: CameraRotation) => {
      rotation = normalizeCameraRotation(next)
      dirty = true
      schedule()
    },
    setQuality: (quality: CameraPipelineQuality) => {
      if (typeof quality.frameRate === 'number' && quality.frameRate > 0) {
        frameRate = quality.frameRate
        frameIntervalMs = Math.max(1, Math.round(1000 / frameRate))
        nextDrawAt = 0
      }
      if (typeof quality.maxOutputSide === 'number') {
        maxOutputSide = quality.maxOutputSide > 0 ? quality.maxOutputSide : 0
      }
      if (typeof quality.maxOutputShortSide === 'number') {
        maxOutputShortSide = quality.maxOutputShortSide > 0 ? quality.maxOutputShortSide : 0
      }
      dirty = true
      schedule()
    },
    refresh: () => {
      dirty = true
      schedule()
    },
    replaceSource: (next: MediaStream) => {
      if (disposed) return
      video.srcObject = next
      void video.play().catch(() => { /* autoplay of a muted camera stream may still be rejected */ })
      dirty = true
      // A stalled callback chain (source ended) may have left the loop idle: restart it.
      cancelPendingFrame()
      schedule()
    },
    dispose: () => {
      disposed = true
      if (timeout !== null) { clearTimeout(timeout); timeout = null }
      clearWatchdog()
      cancelPendingFrame()
      video.removeEventListener('resize', onFrameResize)
      unsubscribe()
      cleanupVideo()
      for (const track of output.getTracks()) {
        try { track.stop() } catch (_error) { /* no-op */ }
      }
    }
  }
}
