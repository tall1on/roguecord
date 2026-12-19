import type {
  DriveGeoWorkerInboundMessage,
  DriveGeoWorkerOutboundMessage,
  DriveGeoWorkerResult
} from '../workers/driveGeoWorker'
import {
  DRIVE_ROUTE_MAX_POINTS,
  getDriveMapCoordinates,
  getRouteHeading,
  isValidDriveRouteCoordinates,
  projectDriveRoutes,
  type DriveRouteProjection,
  type MapPosition
} from './driveGeometry'

type PendingRequest = {
  resolve: (result: DriveGeoWorkerResult) => void
  reject: (reason: unknown) => void
}

type ResultType = DriveGeoWorkerResult['type']
type ResultFor<T extends ResultType> = Extract<DriveGeoWorkerResult, { type: T }>

let worker: Worker | null = null
let workerUnavailable = false
let nextRequestId = 1
const pendingRequests = new Map<number, PendingRequest>()
const routeGeometry = new Map<string, [number, number][]>()

const handleWorkerMessage = (event: MessageEvent<DriveGeoWorkerOutboundMessage>) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  const pending = pendingRequests.get(message.requestId)
  if (!pending) return
  pendingRequests.delete(message.requestId)
  if (message.type === 'result') {
    pending.resolve(message.result)
    return
  }
  pending.reject(new Error(message.message || 'Drive geometry worker request failed'))
}

const resetWorker = () => {
  const currentWorker = worker
  worker = null
  if (currentWorker) {
    currentWorker.removeEventListener('message', handleWorkerMessage)
    currentWorker.removeEventListener('error', handleWorkerFailure)
    currentWorker.removeEventListener('messageerror', handleWorkerFailure)
    try { currentWorker.terminate() } catch (_error) {}
  }
  const error = new Error('Drive geometry worker failed')
  for (const pending of pendingRequests.values()) pending.reject(error)
  pendingRequests.clear()
}

const handleWorkerFailure = () => {
  workerUnavailable = true
  resetWorker()
}

const ensureWorker = (): Worker | null => {
  if (workerUnavailable) return null
  if (worker) return worker
  if (typeof Worker === 'undefined') {
    workerUnavailable = true
    return null
  }
  try {
    const created = new Worker(new URL('../workers/driveGeoWorker.ts', import.meta.url), { type: 'module', name: 'drive-geo' })
    created.addEventListener('message', handleWorkerMessage)
    created.addEventListener('error', handleWorkerFailure)
    created.addEventListener('messageerror', handleWorkerFailure)
    worker = created
    return created
  } catch (_error) {
    workerUnavailable = true
    return null
  }
}

const sendWorkerRequest = (
  activeWorker: Worker,
  buildMessage: (requestId: number) => DriveGeoWorkerInboundMessage
): Promise<DriveGeoWorkerResult> => {
  const requestId = nextRequestId
  nextRequestId += 1
  return new Promise<DriveGeoWorkerResult>((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject })
    try {
      activeWorker.postMessage(buildMessage(requestId))
    } catch (error) {
      pendingRequests.delete(requestId)
      reject(error)
    }
  })
}

const tryWorkerRequest = async <T extends ResultType>(
  buildMessage: (requestId: number) => DriveGeoWorkerInboundMessage,
  expectedType: T
): Promise<ResultFor<T> | null> => {
  const activeWorker = ensureWorker()
  if (!activeWorker) return null
  try {
    const result = await sendWorkerRequest(activeWorker, buildMessage)
    if (result.type !== expectedType) return null
    return result as ResultFor<T>
  } catch (_error) {
    return null
  }
}

export const isDriveGeoWorkerAvailable = (): boolean => !workerUnavailable && typeof Worker !== 'undefined'

export async function validateDriveRouteCoordinates(coordinates: unknown): Promise<boolean> {
  const result = await tryWorkerRequest((requestId) => ({ type: 'validateRoute', requestId, coordinates }), 'validateRoute')
  if (result) return result.valid
  return isValidDriveRouteCoordinates(coordinates)
}

export async function setDriveRouteGeometry(id: string, coordinates: [number, number][]): Promise<boolean> {
  if (!Array.isArray(coordinates) || coordinates.length > DRIVE_ROUTE_MAX_POINTS) {
    routeGeometry.delete(id)
    if (worker) {
      await tryWorkerRequest((requestId) => ({ type: 'deleteRoute', requestId, id }), 'deleteRoute')
    }
    return false
  }
  routeGeometry.set(id, coordinates)
  const result = await tryWorkerRequest((requestId) => ({ type: 'setRoute', requestId, id, coordinates }), 'setRoute')
  if (result) {
    if (!result.valid) routeGeometry.delete(id)
    return result.valid
  }
  const valid = isValidDriveRouteCoordinates(coordinates)
  if (!valid) routeGeometry.delete(id)
  return valid
}

export async function deleteDriveRouteGeometry(id: string): Promise<void> {
  routeGeometry.delete(id)
  if (!worker) return
  await tryWorkerRequest((requestId) => ({ type: 'deleteRoute', requestId, id }), 'deleteRoute')
}

export async function clearDriveRoutes(): Promise<void> {
  routeGeometry.clear()
  if (!worker) return
  await tryWorkerRequest((requestId) => ({ type: 'clearRoutes', requestId }), 'clearRoutes')
}

export const clearDriveRouteGeometries = clearDriveRoutes
export const clearRoutes = clearDriveRoutes

export async function getDriveRouteHeading(id: string, position: MapPosition, lookAheadMeters?: number): Promise<number | null> {
  const result = await tryWorkerRequest(
    (requestId) => ({ type: 'getHeading', requestId, id, position, lookAheadMeters }),
    'getHeading'
  )
  if (result) return result.heading
  const coordinates = routeGeometry.get(id)
  return coordinates ? getRouteHeading(position, coordinates, lookAheadMeters) : null
}

export async function computeDriveMapCoordinatesAsync(
  drivers: MapPosition[],
  destination: MapPosition | null,
  routePositions: MapPosition[] = []
): Promise<[number, number][]> {
  const result = await tryWorkerRequest(
    (requestId) => ({ type: 'projectMap', requestId, drivers, destination, routePositions }),
    'projectMap'
  )
  if (result) return result.coordinates
  return getDriveMapCoordinates(drivers, destination, routePositions)
}

export async function projectDriveRoutesAsync(
  destination: MapPosition | null,
  routeIds: readonly string[]
): Promise<DriveRouteProjection> {
  const ids = [...routeIds]
  const result = await tryWorkerRequest(
    (requestId) => ({ type: 'projectRoutes', requestId, destination, routeIds: ids }),
    'projectRoutes'
  )
  if (result) return result.projection
  const entries: { id: string; coordinates: [number, number][] }[] = []
  for (const id of ids) {
    const coordinates = routeGeometry.get(id)
    if (coordinates) entries.push({ id, coordinates })
  }
  return projectDriveRoutes(destination, entries)
}

export function disposeDriveGeoWorker(): void {
  resetWorker()
  routeGeometry.clear()
}

export const dispose = disposeDriveGeoWorker
