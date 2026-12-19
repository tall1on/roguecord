import {
  TRACK_RECORDING_DB_NAME,
  TRACK_RECORDING_DB_VERSION,
  TRACK_RECORDING_STORE_NAME,
  toTrackRecordingMetadata,
  type QueuedTrackRecording,
  type QueuedTrackRecordingMetadata
} from '../utils/trackRecordingQueueCore'

export type TrackRecordingQueueWorkerInboundMessage =
  | { type: 'put'; requestId: number; entry: QueuedTrackRecording }
  | { type: 'listMetadata'; requestId: number }
  | { type: 'listAll'; requestId: number }
  | { type: 'get'; requestId: number; runId: string }
  | { type: 'delete'; requestId: number; runId: string }
  | { type: 'count'; requestId: number }
  | { type: 'clear'; requestId: number }

export type TrackRecordingQueueWorkerResult =
  | { type: 'put' }
  | { type: 'listMetadata'; entries: QueuedTrackRecordingMetadata[] }
  | { type: 'listAll'; entries: QueuedTrackRecording[] }
  | { type: 'get'; entry: QueuedTrackRecording | null }
  | { type: 'delete' }
  | { type: 'count'; count: number }
  | { type: 'clear' }

export type TrackRecordingQueueWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: TrackRecordingQueueWorkerResult }
  | { type: 'error'; requestId: number; message: string }

type DedicatedWorkerScope = {
  postMessage: (message: TrackRecordingQueueWorkerOutboundMessage) => void
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<TrackRecordingQueueWorkerInboundMessage>) => void
  ) => void
  indexedDB?: IDBFactory
}

const scope = self as unknown as DedicatedWorkerScope

const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  let idb: IDBFactory | undefined
  try {
    idb = scope.indexedDB
  } catch (_error) {
    idb = undefined
  }
  if (!idb) {
    reject(new Error('IndexedDB is unavailable in the recording queue worker'))
    return
  }

  let request: IDBOpenDBRequest
  try {
    request = idb.open(TRACK_RECORDING_DB_NAME, TRACK_RECORDING_DB_VERSION)
  } catch (error) {
    reject(error)
    return
  }
  request.onupgradeneeded = () => {
    const db = request.result
    if (!db.objectStoreNames.contains(TRACK_RECORDING_STORE_NAME)) {
      db.createObjectStore(TRACK_RECORDING_STORE_NAME, { keyPath: 'runId' })
    }
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error ?? new Error('Could not open the recording queue'))
})

const withStore = async <T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> => {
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

const listStoredEntries = (): Promise<QueuedTrackRecording[]> =>
  withStore<QueuedTrackRecording[]>('readonly', (store) => store.getAll() as IDBRequest<QueuedTrackRecording[]>)

const respond = (requestId: number, result: TrackRecordingQueueWorkerResult) => {
  scope.postMessage({ type: 'result', requestId, result })
}

const handleMessage = async (message: TrackRecordingQueueWorkerInboundMessage) => {
  try {
    switch (message.type) {
      case 'put':
        await withStore('readwrite', (store) => store.put(message.entry))
        respond(message.requestId, { type: 'put' })
        return
      case 'listMetadata': {
        const entries = await listStoredEntries()
        respond(message.requestId, {
          type: 'listMetadata',
          entries: entries.map(toTrackRecordingMetadata)
        })
        return
      }
      case 'listAll': {
        const entries = await listStoredEntries()
        respond(message.requestId, { type: 'listAll', entries })
        return
      }
      case 'get': {
        const entry = await withStore<QueuedTrackRecording | undefined>(
          'readonly',
          (store) => store.get(message.runId) as IDBRequest<QueuedTrackRecording | undefined>
        )
        respond(message.requestId, { type: 'get', entry: entry ?? null })
        return
      }
      case 'delete':
        await withStore('readwrite', (store) => store.delete(message.runId))
        respond(message.requestId, { type: 'delete' })
        return
      case 'count': {
        const count = await withStore<number>('readonly', (store) => store.count())
        respond(message.requestId, { type: 'count', count })
        return
      }
      case 'clear':
        await withStore('readwrite', (store) => store.clear())
        respond(message.requestId, { type: 'clear' })
        return
    }
  } catch (error) {
    scope.postMessage({
      type: 'error',
      requestId: message.requestId,
      message: error instanceof Error ? error.message : String(error)
    })
  }
}

scope.addEventListener('message', (event) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  if (typeof message.requestId !== 'number') return
  void handleMessage(message)
})
