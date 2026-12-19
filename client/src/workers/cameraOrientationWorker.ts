import type {
  CameraWorkerCanvasFrame,
  CameraWorkerInboundMessage,
  CameraWorkerOutboundMessage,
  CameraWorkerQuality
} from '../utils/cameraOrientationWorkerProtocol'

type DedicatedWorkerScope = {
  postMessage: (message: CameraWorkerOutboundMessage, transfer?: Transferable[]) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<CameraWorkerInboundMessage>) => void) => void
}

const scope = self as unknown as DedicatedWorkerScope

type Rotation = 0 | 90 | 180 | 270
const MAX_IN_FLIGHT_FRAMES = 2

let rotation: Rotation = 0
let frameRate = 30
let maxOutputSide = 0
let maxOutputShortSide = 0
let frameIntervalMs = Math.round(1000 / frameRate)
let nextFrameAt = 0
let inFlightFrames = 0
let sourceGeneration = 0
let disposed = false
let currentReader: ReadableStreamDefaultReader<VideoFrame> | null = null
let canvas: OffscreenCanvas | null = null
let context: OffscreenCanvasRenderingContext2D | null = null
let canvasOutput: OffscreenCanvas | null = null
let canvasOutputContext: OffscreenCanvasRenderingContext2D | null = null
let lastOutputTimestampUs = 0
let fatalError = false
let readyPosted = false

const postReady = () => {
  if (disposed || fatalError || readyPosted) return
  try {
    scope.postMessage({ type: 'ready' })
    readyPosted = true
  } catch (_error) {
    // The worker is shutting down.
  }
}

const postFatalError = (error: unknown) => {
  if (disposed) return
  try {
    scope.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
      fatal: true
    })
  } catch (_closeError) {
    // The worker channel is already gone.
  }
}

const cancelCurrentReader = () => {
  const reader = currentReader
  currentReader = null
  if (!reader) return
  try { reader.cancel().catch(() => { /* no-op */ }) } catch (_error) { /* no-op */ }
}

const failFatal = (error: unknown) => {
  if (disposed || fatalError) return
  fatalError = true
  postFatalError(error)
  cancelCurrentReader()
}

const normalizeRotation = (degrees: number): Rotation => {
  if (!Number.isFinite(degrees)) return 0
  return ((((Math.round(degrees / 90) * 90) % 360) + 360) % 360) as Rotation
}

const setFrameRate = (nextFrameRate: number | undefined) => {
  if (typeof nextFrameRate !== 'number' || !Number.isFinite(nextFrameRate) || nextFrameRate <= 0) return
  frameRate = nextFrameRate
  frameIntervalMs = Math.max(1, Math.round(1000 / frameRate))
  nextFrameAt = 0
}

const applyQuality = (quality: CameraWorkerQuality) => {
  if (typeof quality.frameRate === 'number') setFrameRate(quality.frameRate)
  if (typeof quality.maxOutputSide === 'number') {
    maxOutputSide = quality.maxOutputSide > 0 ? quality.maxOutputSide : 0
  }
  if (typeof quality.maxOutputShortSide === 'number') {
    maxOutputShortSide = quality.maxOutputShortSide > 0 ? quality.maxOutputShortSide : 0
  }
  nextFrameAt = 0
}

const computeOutputDimensions = (rawWidth: number, rawHeight: number) => {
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
    width: Math.max(2, Math.round((rotatedWidth * scale) / 2) * 2),
    height: Math.max(2, Math.round((rotatedHeight * scale) / 2) * 2)
  }
}

const drawRotatedFrame = (
  targetCanvas: OffscreenCanvas,
  targetContext: OffscreenCanvasRenderingContext2D,
  source: CanvasImageSource,
  width: number,
  height: number
) => {
  if (targetCanvas.width !== width || targetCanvas.height !== height) {
    targetCanvas.width = width
    targetCanvas.height = height
    // Resizing an OffscreenCanvas resets context state; the cached context object stays valid.
  }
  targetContext.save()
  targetContext.clearRect(0, 0, width, height)
  targetContext.translate(width / 2, height / 2)
  targetContext.rotate((rotation * Math.PI) / 180)
  if (rotation % 180 === 0) {
    targetContext.drawImage(source, -width / 2, -height / 2, width, height)
  } else {
    targetContext.drawImage(source, -height / 2, -width / 2, height, width)
  }
  targetContext.restore()
}

const getCanvasFrameDimensions = (frame: CameraWorkerCanvasFrame) => {
  if ('displayWidth' in frame) {
    return {
      width: frame.displayWidth || frame.codedWidth,
      height: frame.displayHeight || frame.codedHeight
    }
  }
  return { width: frame.width, height: frame.height }
}

const nextOutputTimestamp = () => {
  const timestampUs = Math.max(lastOutputTimestampUs + 1, Math.round(performance.now() * 1000))
  lastOutputTimestampUs = timestampUs
  return timestampUs
}

const postOutputFrame = (outputFrame: VideoFrame, generation: number) => {
  if (disposed || generation !== sourceGeneration) {
    outputFrame.close()
    return
  }
  inFlightFrames += 1
  try {
    scope.postMessage({ type: 'frame', frame: outputFrame }, [outputFrame as unknown as Transferable])
  } catch (error) {
    inFlightFrames = Math.max(0, inFlightFrames - 1)
    try { outputFrame.close() } catch (_closeError) { /* no-op */ }
    throw error
  }
}

const processFrame = (frame: VideoFrame, generation: number) => {
  let openFrame: VideoFrame | null = frame
  try {
    if (disposed || fatalError || generation !== sourceGeneration || inFlightFrames >= MAX_IN_FLIGHT_FRAMES) {
      frame.close()
      openFrame = null
      return
    }

    const now = performance.now()
    if (now < nextFrameAt) {
      frame.close()
      openFrame = null
      return
    }
    nextFrameAt += frameIntervalMs
    // If the worker was paused (device suspend/background), do not burst-catch up.
    if (nextFrameAt <= now) nextFrameAt = now + frameIntervalMs

    const rawWidth = frame.displayWidth || frame.codedWidth
    const rawHeight = frame.displayHeight || frame.codedHeight
    if (!rawWidth || !rawHeight) {
      frame.close()
      openFrame = null
      return
    }

    const { width, height } = computeOutputDimensions(rawWidth, rawHeight)
    const requiresTransform = rotation !== 0 || width !== rawWidth || height !== rawHeight

    // Fast path: no rotation/scaling needed. Forward the original camera VideoFrame untouched so
    // its native YUV format/color space/range (SDR BT.709) is preserved instead of being converted
    // to RGB through a canvas, which shows up as washed-out/odd colors on HDR displays.
    if (!requiresTransform) {
      const sourceTimestampUs = Number.isFinite(frame.timestamp) && frame.timestamp > 0
        ? frame.timestamp
        : 0
      if (sourceTimestampUs > lastOutputTimestampUs) {
        lastOutputTimestampUs = sourceTimestampUs
        postOutputFrame(frame, generation)
        openFrame = null
        return
      }
      // Source timestamps can restart at 0 after a capture recovery; re-wrap the frame with a
      // monotonic timestamp while keeping its original pixel format and color metadata.
      const timestampUs = nextOutputTimestamp()
      let wrappedFrame: VideoFrame
      try {
        wrappedFrame = new VideoFrame(frame, { timestamp: timestampUs })
      } catch (_error) {
        wrappedFrame = frame
        lastOutputTimestampUs = timestampUs
        postOutputFrame(wrappedFrame, generation)
        openFrame = null
        return
      }
      frame.close()
      openFrame = null
      postOutputFrame(wrappedFrame, generation)
      return
    }

    if (!canvas) {
      try {
        canvas = new OffscreenCanvas(width, height)
        context = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' })
      } catch (error) {
        canvas = null
        context = null
        failFatal(error)
        frame.close()
        openFrame = null
        return
      }
    }
    if (!context) {
      failFatal(new Error('OffscreenCanvas 2D context unavailable'))
      frame.close()
      openFrame = null
      return
    }
    drawRotatedFrame(canvas, context, frame, width, height)

    const outputFrame = new VideoFrame(canvas, { timestamp: nextOutputTimestamp() })
    frame.close()
    openFrame = null
    postOutputFrame(outputFrame, generation)
  } catch (error) {
    if (openFrame) {
      try { openFrame.close() } catch (_closeError) { /* no-op */ }
    }
    failFatal(error)
  }
}

const startPump = (stream: ReadableStream<VideoFrame>) => {
  if (disposed || fatalError) return
  sourceGeneration += 1
  const generation = sourceGeneration
  nextFrameAt = 0
  const previousReader = currentReader
  currentReader = null
  if (previousReader) {
    try { previousReader.cancel().catch(() => { /* no-op */ }) } catch (_error) { /* no-op */ }
  }

  let reader: ReadableStreamDefaultReader<VideoFrame>
  try {
    reader = stream.getReader()
  } catch (error) {
    failFatal(error)
    return
  }
  currentReader = reader
  postReady()
  void (async () => {
    try {
      while (!disposed && !fatalError && generation === sourceGeneration) {
        const { done, value: frame } = await reader.read()
        if (done) break
        if (!frame) continue
        if (disposed || fatalError || generation !== sourceGeneration) {
          frame.close()
          break
        }
        processFrame(frame, generation)
      }
    } catch (error) {
      if (!disposed && !fatalError && generation === sourceGeneration) {
        failFatal(error)
      }
    } finally {
      if (currentReader === reader) currentReader = null
      try { reader.releaseLock() } catch (_error) { /* no-op */ }
    }
  })()
}

const handleMessage = (message: CameraWorkerInboundMessage) => {
  if (fatalError && message.type !== 'dispose') {
    if (message.type === 'canvasFrame' && message.frame) {
      try { message.frame.close() } catch (_closeError) { /* no-op */ }
    }
    return
  }

  switch (message.type) {
    case 'configure':
      rotation = normalizeRotation(message.config.rotation)
      setFrameRate(message.config.frameRate)
      maxOutputSide = message.config.maxOutputSide > 0 ? message.config.maxOutputSide : 0
      maxOutputShortSide = message.config.maxOutputShortSide > 0 ? message.config.maxOutputShortSide : 0
      nextFrameAt = 0
      postReady()
      break
    case 'attach':
      if (!disposed && message.stream) startPump(message.stream)
      break
    case 'attachCanvas': {
      if (disposed) break
      sourceGeneration += 1
      cancelCurrentReader()
      rotation = normalizeRotation(message.config.rotation)
      setFrameRate(message.config.frameRate)
      maxOutputSide = message.config.maxOutputSide > 0 ? message.config.maxOutputSide : 0
      maxOutputShortSide = message.config.maxOutputShortSide > 0 ? message.config.maxOutputShortSide : 0
      nextFrameAt = 0
      canvasOutput = message.canvas
      canvasOutputContext = null
      if (!canvasOutput) {
        failFatal(new Error('OffscreenCanvas unavailable'))
        break
      }
      try {
        canvasOutputContext = canvasOutput.getContext('2d', { alpha: false, colorSpace: 'srgb' })
      } catch (error) {
        canvasOutputContext = null
        failFatal(error)
        break
      }
      if (!canvasOutputContext) {
        failFatal(new Error('OffscreenCanvas 2D context unavailable'))
        break
      }
      postReady()
      break
    }
    case 'canvasFrame': {
      const frame = message.frame
      if (disposed) {
        if (frame) {
          try { frame.close() } catch (_closeError) { /* no-op */ }
        }
        break
      }
      // Once a fatal error has been reported, stop consuming/acking frames so the main thread can
      // fall back to another pipeline instead of publishing a frozen black canvas track forever.
      if (fatalError || !canvasOutput || !canvasOutputContext) {
        if (frame) {
          try { frame.close() } catch (_closeError) { /* no-op */ }
        }
        break
      }
      let failed = false
      try {
        if (frame) {
          const { width: rawWidth, height: rawHeight } = getCanvasFrameDimensions(frame)
          if (rawWidth > 0 && rawHeight > 0) {
            const { width, height } = computeOutputDimensions(rawWidth, rawHeight)
            drawRotatedFrame(canvasOutput, canvasOutputContext, frame, width, height)
          }
        }
      } catch (error) {
        failed = true
        failFatal(error)
      } finally {
        if (frame) {
          try { frame.close() } catch (_closeError) { /* no-op */ }
        }
      }
      if (!failed && !fatalError && !disposed && canvasOutputContext) {
        try { scope.postMessage({ type: 'ack' }) } catch (_error) { /* no-op */ }
      }
      break
    }
    case 'setRotation':
      rotation = normalizeRotation(message.rotation)
      nextFrameAt = 0
      break
    case 'setQuality':
      applyQuality(message.quality)
      break
    case 'refresh':
      nextFrameAt = 0
      break
    case 'ack':
      if (inFlightFrames > 0) inFlightFrames -= 1
      break
    case 'dispose': {
      disposed = true
      sourceGeneration += 1
      cancelCurrentReader()
      canvas = null
      context = null
      canvasOutput = null
      canvasOutputContext = null
      inFlightFrames = 0
      break
    }
  }
}

scope.addEventListener('message', (event) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  try {
    handleMessage(message)
  } catch (error) {
    failFatal(error)
  }
})
