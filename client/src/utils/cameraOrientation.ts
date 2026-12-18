import type {
  CameraWorkerInboundMessage,
  CameraWorkerOutboundMessage
} from './cameraOrientationWorkerProtocol'

export type CameraRotation = 0 | 90 | 180 | 270
export type DeviceOrientation = 'portrait' | 'landscape'

const MAX_OUTPUT_SIDE = 640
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

type TrackProcessorLike = {
  readable: ReadableStream<VideoFrame>
}

type TrackGeneratorLike = {
  track: MediaStreamTrack
  writable: WritableStream<VideoFrame>
}

type TrackProcessorCtor = new (init: { track: MediaStreamTrack }) => TrackProcessorLike

const createTrackProcessor = (track: MediaStreamTrack): TrackProcessorLike | null => {
  const Processor = (globalThis as unknown as { MediaStreamTrackProcessor?: TrackProcessorCtor }).MediaStreamTrackProcessor
  if (typeof Processor !== 'function') return null
  try {
    const processor = new Processor({ track })
    if (!processor?.readable) return null
    return processor
  } catch (error) {
    console.warn('[WebRTC][camera] MediaStreamTrackProcessor unavailable for track:', error)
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
    } catch (error) {
      console.warn('[WebRTC][camera] MediaStreamTrackGenerator unavailable:', error)
    }
  }
  if (typeof globals.VideoTrackGenerator === 'function') {
    try {
      const generator = new globals.VideoTrackGenerator()
      if (generator?.track && generator?.writable) {
        return { track: generator.track, writable: generator.writable }
      }
    } catch (error) {
      console.warn('[WebRTC][camera] VideoTrackGenerator unavailable:', error)
    }
  }
  return null
}

const canUseCameraWorker = (): boolean =>
  typeof window !== 'undefined'
  && typeof Worker !== 'undefined'
  && typeof OffscreenCanvas !== 'undefined'
  && typeof VideoFrame !== 'undefined'

/**
 * Worker-backed camera pipeline: MediaStreamTrackProcessor reads raw camera frames, a dedicated
 * worker rotates/scales/throttles them on an OffscreenCanvas (independent of main-thread rAF /
 * requestVideoFrameCallback throttling while the tab is in the background), and the main thread
 * only forwards the finished VideoFrames into a MediaStreamTrackGenerator track.
 */
const createWorkerOrientationStream = (
  source: MediaStream, options: CameraPipelineQuality & { rotation?: CameraRotation } = {}
): OrientationAwareStream | null => {
  if (!canUseCameraWorker()) return null
  const sourceTrack = source.getVideoTracks()[0]
  if (!sourceTrack) return null
  const initialProcessor = createTrackProcessor(sourceTrack)
  if (!initialProcessor) return null
  const generator = createTrackGenerator()
  if (!generator) return null

  let worker: Worker
  try {
    worker = new Worker(new URL('../workers/cameraOrientationWorker.ts', import.meta.url), {
      type: 'module',
      name: 'camera-orientation'
    })
  } catch (error) {
    console.warn('[WebRTC][camera] Failed to create camera worker, falling back to main thread:', error)
    return null
  }

  let frameRate = options.frameRate && options.frameRate > 0 ? options.frameRate : 20
  const hasExplicitOutputCap = options.maxOutputSide !== undefined || options.maxOutputShortSide !== undefined
  let maxOutputSide = hasExplicitOutputCap
    ? (options.maxOutputSide && options.maxOutputSide > 0 ? options.maxOutputSide : 0)
    : MAX_OUTPUT_SIDE
  let maxOutputShortSide = options.maxOutputShortSide && options.maxOutputShortSide > 0 ? options.maxOutputShortSide : 0
  let rotation: CameraRotation = normalizeCameraRotation(options.rotation ?? loadCameraRotation())

  const outputTrack = generator.track
  try { outputTrack.contentHint = 'motion' } catch (_error) { /* no-op */ }
  const output = new MediaStream([outputTrack])
  const writer = generator.writable.getWriter()
  let disposed = false
  let writing = false
  let writerErrored = false
  let pendingFrame: VideoFrame | null = null

  const closeFrame = (frame: VideoFrame | null) => {
    if (!frame) return
    try { frame.close() } catch (_error) { /* no-op */ }
  }

  const postControl = (message: CameraWorkerInboundMessage, transfer?: Transferable[]) => {
    if (disposed) return
    try {
      if (transfer) worker.postMessage(message, transfer)
      else worker.postMessage(message)
    } catch (error) {
      console.warn('[WebRTC][camera] Failed to post message to camera worker:', error)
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
            console.warn('[WebRTC][camera] Camera output track writer failed:', error)
          }
        }
        closeFrame(frame)
        sendAck()
      }
    } finally {
      writing = false
    }
  }

  const onWorkerMessage = (event: MessageEvent<CameraWorkerOutboundMessage>) => {
    const message = event.data
    if (!message || typeof message !== 'object') return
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
    if (message.type === 'error') {
      console.warn('[WebRTC][camera] Camera worker reported an error:', message.message)
    }
  }

  const onWorkerError = (event: ErrorEvent) => {
    if (disposed) return
    console.warn('[WebRTC][camera] Camera worker failed:', event.message || event)
  }

  worker.addEventListener('message', onWorkerMessage)
  worker.addEventListener('error', onWorkerError)

  postControl({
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
    postControl({ type: 'attach', stream: processor.readable }, [processor.readable as unknown as Transferable])
    return true
  }
  if (!attachTrack(sourceTrack)) {
    worker.removeEventListener('message', onWorkerMessage)
    worker.removeEventListener('error', onWorkerError)
    try { worker.terminate() } catch (_error) { /* no-op */ }
    return null
  }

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
      attachTrack(nextTrack)
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      worker.removeEventListener('message', onWorkerMessage)
      worker.removeEventListener('error', onWorkerError)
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

/**
 * Wraps a raw camera stream in a rotation/quality pipeline.
 *
 * The browser already delivers camera frames in the orientation of the display, so no automatic
 * correction is guessed here. The user picks a rotation once (first-run preview) and the pipeline
 * bakes it into the encoded frames, so the live view, the recording and every remote viewer stay
 * consistent. When the device rotates, the frame shape changes and the pipeline adapts while keeping
 * the chosen rotation. Prefers a Web Worker (keeps frames flowing when the tab is backgrounded) and
 * falls back to the main-thread canvas pipeline when OffscreenCanvas/WebCodecs track streams are
 * unavailable.
 */
export const createOrientationAwareStream = (
  source: MediaStream, options: CameraPipelineQuality & { rotation?: CameraRotation } = {}
): OrientationAwareStream | null => {
  const workerStream = createWorkerOrientationStream(source, options)
  if (workerStream) return workerStream
  return createMainThreadOrientationStream(source, options)
}

const createMainThreadOrientationStream = (
  source: MediaStream, options: CameraPipelineQuality & { rotation?: CameraRotation } = {}
): OrientationAwareStream | null => {
  // Non-browser environments (SSR/tests) cannot run the canvas pipeline; callers fall back to the raw track.
  if (typeof document === 'undefined' || typeof HTMLCanvasElement === 'undefined' || !document.body) return null
  const canvas = document.createElement('canvas')
  if (typeof canvas.captureStream !== 'function') return null

  let frameRate = options.frameRate && options.frameRate > 0 ? options.frameRate : 20
  const hasExplicitOutputCap = options.maxOutputSide !== undefined || options.maxOutputShortSide !== undefined
  let maxOutputSide = hasExplicitOutputCap
    ? (options.maxOutputSide && options.maxOutputSide > 0 ? options.maxOutputSide : 0)
    : MAX_OUTPUT_SIDE
  let maxOutputShortSide = options.maxOutputShortSide && options.maxOutputShortSide > 0 ? options.maxOutputShortSide : 0
  let rotation: CameraRotation = normalizeCameraRotation(options.rotation ?? loadCameraRotation())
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
  void video.play().catch(() => { /* autoplay of a muted camera stream may still be rejected */ })

  const context = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' })
  // Capture at the highest supported output rate and throttle drawing in schedule(): the manual
  // draw loop controls the real FPS, so quality changes can adjust 15/24/30/60 FPS live without
  // replacing the producer's track.
  const output = canvas.captureStream(Math.max(60, frameRate))
  let disposed = false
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
      try { video.pause() } catch (_error) { /* no-op */ }
      video.srcObject = null
      video.remove()
      for (const track of output.getTracks()) {
        try { track.stop() } catch (_error) { /* no-op */ }
      }
    }
  }
}
