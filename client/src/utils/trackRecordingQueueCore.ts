// Shared types and pure helpers for the durable on-device track recording queue.

export type QueuedTrackRecording = {
  runId: string
  mimeType: string
  durationMs: number
  size: number
  createdAt: number
  blob: Blob
  /** Guild connection the run belongs to, so a clip is never uploaded to another server. */
  connectionId?: string | null
}

export type QueuedTrackRecordingMetadata = Omit<QueuedTrackRecording, 'blob'>

export const TRACK_RECORDING_DB_NAME = 'roguecord-track-recordings'
export const TRACK_RECORDING_STORE_NAME = 'pending'
export const TRACK_RECORDING_DB_VERSION = 1

export const compareTrackRecordingsByCreatedAt = (
  a: { createdAt: number },
  b: { createdAt: number }
): number => a.createdAt - b.createdAt

export const toTrackRecordingMetadata = (entry: QueuedTrackRecording): QueuedTrackRecordingMetadata => {
  const metadata: QueuedTrackRecordingMetadata = {
    runId: entry.runId,
    mimeType: entry.mimeType,
    durationMs: entry.durationMs,
    size: entry.size,
    createdAt: entry.createdAt
  }
  if ('connectionId' in entry) metadata.connectionId = entry.connectionId
  return metadata
}

/**
 * Merges persisted entries with the in-memory fallback map. Persisted entries win on duplicate
 * runIds, and equal createdAt timestamps keep persisted key order followed by fallback order.
 */
export const mergeTrackRecordingEntries = <T extends { runId: string; createdAt: number }>(
  stored: readonly T[],
  memory: Iterable<T>
): T[] => {
  const merged = new Map(stored.map((entry) => [entry.runId, entry]))
  for (const entry of memory) {
    if (!merged.has(entry.runId)) merged.set(entry.runId, entry)
  }
  return [...merged.values()].sort(compareTrackRecordingsByCreatedAt)
}
