// Durable on-device queue for finished track recordings. Clips are written here before any upload
// attempt so they survive a disconnect, a failed upload, or a page reload, and can be retried until
// the server confirms it has the recording.

import {
  TRACK_RECORDING_DB_NAME,
  TRACK_RECORDING_DB_VERSION,
  TRACK_RECORDING_STORE_NAME,
  compareTrackRecordingsByCreatedAt,
  mergeTrackRecordingEntries,
  toTrackRecordingMetadata,
  type QueuedTrackRecording,
  type QueuedTrackRecordingMetadata
} from './trackRecordingQueueCore'
import {
  countTrackRecordingsInWorker,
  deleteTrackRecordingInWorker,
  getTrackRecordingInWorker,
  isTrackRecordingQueueWorkerAvailable,
  listTrackRecordingMetadataInWorker,
  listTrackRecordingsInWorker,
  putTrackRecordingInWorker
} from './trackRecordingQueueWorkerClient'

export type { QueuedTrackRecording, QueuedTrackRecordingMetadata }

const memoryFallback = new Map<string, QueuedTrackRecording>()

const hasIndexedDb = () => typeof indexedDB !== 'undefined'

const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const request = indexedDB.open(TRACK_RECORDING_DB_NAME, TRACK_RECORDING_DB_VERSION)
  request.onupgradeneeded = () => {
    const db = request.result
    if (!db.objectStoreNames.contains(TRACK_RECORDING_STORE_NAME)) {
      db.createObjectStore(TRACK_RECORDING_STORE_NAME, { keyPath: 'runId' })
    }
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error ?? new Error('Could not open the recording queue'))
})

const withStore = async <T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      let transaction: IDBTransaction
      let request: IDBRequest<T>
      try {
        transaction = db.transaction(TRACK_RECORDING_STORE_NAME, mode)
        request = operation(transaction.objectStore(TRACK_RECORDING_STORE_NAME))
      } catch (error) {
        reject(error)
        return
      }

      let settled = false
      let requestResult!: T
      let requestError: DOMException | null = null
      const rejectOnce = (error: unknown) => {
        if (settled) return
        settled = true
        reject(error)
      }

      transaction.oncomplete = () => {
        if (settled) return
        settled = true
        resolve(requestResult)
      }
      transaction.onerror = () => {
        rejectOnce(transaction.error ?? requestError ?? new Error('Recording queue transaction failed'))
      }
      transaction.onabort = () => {
        rejectOnce(transaction.error ?? requestError ?? new Error('Recording queue transaction aborted'))
      }
      request.onerror = () => {
        requestError = request.error
      }
      request.onsuccess = () => {
        requestResult = request.result
      }
    })
  } finally {
    try { db.close() } catch (_error) { /* already closed */ }
  }
}

const listMemoryFallbackEntries = (): QueuedTrackRecording[] =>
  [...memoryFallback.values()].sort(compareTrackRecordingsByCreatedAt)

const enqueueTrackRecordingFallback = async (entry: QueuedTrackRecording): Promise<void> => {
  if (!hasIndexedDb()) {
    memoryFallback.set(entry.runId, entry)
    return
  }
  try {
    await withStore('readwrite', (store) => store.put(entry))
  } catch {
    // IndexedDB can fail (private mode, quota); fall back to memory so the clip is still retried now.
    memoryFallback.set(entry.runId, entry)
  }
}

const listTrackRecordingsFallback = async (): Promise<QueuedTrackRecording[]> => {
  if (!hasIndexedDb()) return listMemoryFallbackEntries()
  try {
    const all = await withStore<QueuedTrackRecording[]>('readonly', (store) => store.getAll() as IDBRequest<QueuedTrackRecording[]>)
    return mergeTrackRecordingEntries(all, memoryFallback.values())
  } catch {
    return listMemoryFallbackEntries()
  }
}

const getTrackRecordingFallback = async (runId: string): Promise<QueuedTrackRecording | null> => {
  const memoryEntry = memoryFallback.get(runId)
  if (!hasIndexedDb()) return memoryEntry ?? null
  try {
    const stored = await withStore<QueuedTrackRecording | undefined>(
      'readonly',
      (store) => store.get(runId) as IDBRequest<QueuedTrackRecording | undefined>
    )
    return stored ?? memoryEntry ?? null
  } catch {
    return memoryEntry ?? null
  }
}

const removeTrackRecordingFallback = async (runId: string): Promise<void> => {
  if (!hasIndexedDb()) return
  try {
    await withStore('readwrite', (store) => store.delete(runId))
  } catch {
    // A stale IndexedDB entry is skipped by the status check before upload.
  }
}

const countTrackRecordingsFallback = async (): Promise<number> => {
  if (!hasIndexedDb()) return memoryFallback.size
  try {
    const stored = await withStore<number>('readonly', (store) => store.count())
    return Math.max(stored, memoryFallback.size)
  } catch {
    return memoryFallback.size
  }
}

const runWithWorker = async <T>(
  workerOperation: () => Promise<T>,
  fallbackOperation: () => Promise<T>
): Promise<T> => {
  if (isTrackRecordingQueueWorkerAvailable()) {
    try {
      return await workerOperation()
    } catch {
      // Fall back to the main-thread implementation whenever the worker or its IndexedDB fails.
    }
  }
  return await fallbackOperation()
}

export const enqueueTrackRecording = async (entry: QueuedTrackRecording): Promise<void> => {
  await runWithWorker(
    () => putTrackRecordingInWorker(entry),
    () => enqueueTrackRecordingFallback(entry)
  )
}

export const listTrackRecordings = async (): Promise<QueuedTrackRecording[]> =>
  await runWithWorker(
    async () => mergeTrackRecordingEntries(await listTrackRecordingsInWorker(), memoryFallback.values()),
    listTrackRecordingsFallback
  )

export const listTrackRecordingMetadata = async (): Promise<QueuedTrackRecordingMetadata[]> =>
  await runWithWorker(
    async () => mergeTrackRecordingEntries(
      await listTrackRecordingMetadataInWorker(),
      [...memoryFallback.values()].map(toTrackRecordingMetadata)
    ),
    async () => (await listTrackRecordingsFallback()).map(toTrackRecordingMetadata)
  )

export const getTrackRecording = async (runId: string): Promise<QueuedTrackRecording | null> =>
  await runWithWorker(
    async () => {
      const stored = await getTrackRecordingInWorker(runId)
      if (stored) return stored
      return memoryFallback.get(runId) ?? null
    },
    () => getTrackRecordingFallback(runId)
  )

export const removeTrackRecording = async (runId: string): Promise<void> => {
  memoryFallback.delete(runId)
  await runWithWorker(
    () => deleteTrackRecordingInWorker(runId),
    () => removeTrackRecordingFallback(runId)
  )
}

export const countTrackRecordings = async (): Promise<number> =>
  await runWithWorker(
    async () => Math.max(await countTrackRecordingsInWorker(), memoryFallback.size),
    countTrackRecordingsFallback
  )

/** Test-only: clears the in-memory fallback used when IndexedDB is unavailable. */
export const clearTrackRecordingMemoryFallback = (): void => {
  memoryFallback.clear()
}
