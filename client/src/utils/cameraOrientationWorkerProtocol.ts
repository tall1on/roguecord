export type CameraWorkerQuality = {
  frameRate?: number
  maxOutputSide?: number
  maxOutputShortSide?: number
}

export type CameraWorkerConfig = {
  rotation: number
  frameRate: number
  maxOutputSide: number
  maxOutputShortSide: number
}

export type CameraWorkerCanvasFrame = ImageBitmap | VideoFrame

export type CameraWorkerInboundMessage =
  | { type: 'configure'; config: CameraWorkerConfig }
  | { type: 'attach'; stream: ReadableStream<VideoFrame> }
  | { type: 'attachCanvas'; canvas: OffscreenCanvas; config: CameraWorkerConfig }
  | { type: 'canvasFrame'; frame: CameraWorkerCanvasFrame }
  | { type: 'setRotation'; rotation: number }
  | { type: 'setQuality'; quality: CameraWorkerQuality }
  | { type: 'refresh' }
  | { type: 'ack' }
  | { type: 'dispose' }

export type CameraWorkerOutboundMessage =
  | { type: 'frame'; frame: VideoFrame }
  | { type: 'ack' }
  | { type: 'ready' }
  | { type: 'error'; message?: string; fatal?: boolean }
