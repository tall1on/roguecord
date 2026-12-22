import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useChatStore } from './chat'
import { getDriveRecordingStatus } from '../utils/driveTracks'
import {
  countTrackRecordings,
  enqueueTrackRecording,
  getTrackRecording,
  listTrackRecordingMetadata,
  removeTrackRecording,
  type QueuedTrackRecording
} from '../utils/trackRecordingQueue'

export type TrackRecordingStoreInput = {
  runId: string
  file: Blob
  mimeType: string
  durationMs: number
  connectionId?: string | null
}

const BASE_RETRY_DELAY_MS = 2_000
const MAX_RETRY_DELAY_MS = 60_000

/**
 * Durable upload pipeline for finished track recordings.
 *
 * Recordings are written to IndexedDB first, then uploaded with backoff. Retries resume whenever the
 * socket reconnects, and a run is skipped once the server reports it already has the recording, so a
 * clip is never lost to a short outage and never uploaded twice.
 */
export const useTrackRecordingUploadsStore = defineStore('trackRecordingUploads', () => {
  const chatStore = useChatStore()
  const pendingCount = ref(0)

  let processing = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let initialized = false
  let rescanRequested = false

  const refreshCount = async (): Promise<void> => {
    try { pendingCount.value = await countTrackRecordings() } catch { /* non-fatal */ }
  }

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const scheduleRetry = () => {
    if (retryTimer !== null) return
    const delay = Math.min(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, MAX_RETRY_DELAY_MS)
    retryAttempt++
    retryTimer = setTimeout(() => {
      retryTimer = null
      void process()
    }, delay)
  }

  // Errors the server tags as permanent for this run. Anything else (a stale upload session, a
  // transient save failure, a socket hiccup) stays queued and is retried, so a recoverable clip
  // is never deleted just because an upload attempt failed.
  const NON_RETRYABLE_CODES = new Set(['run_not_found', 'unsupported_format', 'invalid_metadata', 'invalid_duration'])

  const isNonRetryable = (error: unknown): boolean => {
    const code = (error as { code?: unknown } | null)?.code
    if (typeof code === 'string') return NON_RETRYABLE_CODES.has(code)
    const message = error instanceof Error ? error.message.toLowerCase() : ''
    return message.includes('track run not found')
      || message.includes('track run no longer exists')
      || message.includes('unsupported drive recording format')
  }

  const process = async (): Promise<void> => {
    if (processing || !chatStore.isConnected) return
    processing = true
    try {
      const processed = new Set<string>()
      // Process a snapshot per sweep. New work enqueued (or a reconnect) during the sweep requests
      // one fresh snapshot afterwards instead of re-listing the queue for every entry.
      while (chatStore.isConnected) {
        rescanRequested = false
        const entries = await listTrackRecordingMetadata()
        if (!chatStore.isConnected) break
        if (!entries.length) {
          if (!rescanRequested) break
          continue
        }
        const activeConnectionId = chatStore.activeConnectionId ?? null
        let scheduledRetry = false
        for (const entry of entries) {
          if (!chatStore.isConnected) break
          if (processed.has(entry.runId)) continue
          // Clips are only uploaded while connected to the guild that produced the run. A clip
          // from another guild stays queued (instead of being uploaded and rejected as a missing
          // run) until that guild is connected again.
          if (entry.connectionId && entry.connectionId !== activeConnectionId) continue
          processed.add(entry.runId)
          try {
            const alreadyStored = await getDriveRecordingStatus(chatStore, entry.runId, new AbortController().signal)
            if (alreadyStored) {
              await removeTrackRecording(entry.runId)
              continue
            }
            const recording = await getTrackRecording(entry.runId)
            if (!recording) {
              await removeTrackRecording(entry.runId)
              continue
            }
            await chatStore.uploadTrackRecording({
              runId: recording.runId,
              file: recording.blob,
              mimeType: recording.mimeType,
              durationMs: recording.durationMs
            })
            await removeTrackRecording(entry.runId)
            retryAttempt = 0
          } catch (error) {
            // Without a known origin, this may just be the wrong server for the clip. Keep it.
            if (!entry.connectionId && (error as { code?: unknown } | null)?.code === 'run_not_found') continue
            if (isNonRetryable(error)) {
              console.warn('[Drive][recording] Dropping un-uploadable recording:', entry.runId, error)
              await removeTrackRecording(entry.runId)
              retryAttempt = 0
              continue
            }
            console.warn('[Drive][recording] Upload failed, retrying later:', error)
            scheduleRetry()
            scheduledRetry = true
            break
          }
        }
        if (scheduledRetry || !chatStore.isConnected || !rescanRequested) break
      }
    } finally {
      processing = false
      await refreshCount()
    }
  }

  const enqueue = async (input: TrackRecordingStoreInput): Promise<void> => {
    const entry: QueuedTrackRecording = {
      runId: input.runId,
      mimeType: input.mimeType,
      durationMs: input.durationMs,
      size: input.file.size,
      createdAt: Date.now(),
      blob: input.file,
      connectionId: input.connectionId ?? null
    }
    await enqueueTrackRecording(entry)
    rescanRequested = true
    await refreshCount()
    void process()
  }

  const init = (): void => {
    if (initialized) return
    initialized = true
    watch(() => chatStore.isConnected, (connected) => {
      if (!connected) return
      retryAttempt = 0
      clearRetry()
      rescanRequested = true
      void process()
    })
    void refreshCount()
    void process()
  }

  return { pendingCount, enqueue, process, init }
})
