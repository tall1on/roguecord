import {
  getDriveMapCoordinates,
  getRouteHeading,
  isValidDriveRouteCoordinates,
  projectDriveRoutes,
  type DriveRouteProjection,
  type MapPosition
} from '../utils/driveGeometry';

export type DriveGeoWorkerInboundMessage =
  | { type: 'validateRoute'; requestId: number; coordinates: unknown }
  | { type: 'setRoute'; requestId: number; id: string; coordinates: [number, number][] }
  | { type: 'deleteRoute'; requestId: number; id: string }
  | { type: 'clearRoutes'; requestId: number }
  | { type: 'getHeading'; requestId: number; id: string; position: MapPosition; lookAheadMeters?: number }
  | { type: 'projectMap'; requestId: number; drivers: MapPosition[]; destination: MapPosition | null; routePositions?: MapPosition[]; routeIds?: string[] }
  | { type: 'projectRoutes'; requestId: number; destination: MapPosition | null; routeIds: string[] };

export type DriveGeoWorkerResult =
  | { type: 'validateRoute'; valid: boolean }
  | { type: 'setRoute'; valid: boolean }
  | { type: 'deleteRoute'; removed: boolean }
  | { type: 'clearRoutes' }
  | { type: 'getHeading'; heading: number | null }
  | { type: 'projectMap'; coordinates: [number, number][] }
  | { type: 'projectRoutes'; projection: DriveRouteProjection };

export type DriveGeoWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: DriveGeoWorkerResult }
  | { type: 'error'; requestId: number; message: string };

type DedicatedWorkerScope = {
  postMessage: (message: DriveGeoWorkerOutboundMessage) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<DriveGeoWorkerInboundMessage>) => void) => void
};

const scope = self as unknown as DedicatedWorkerScope;
const routes = new Map<string, [number, number][]>();

const respond = (requestId: number, result: DriveGeoWorkerResult) => {
  scope.postMessage({ type: 'result', requestId, result });
};

const handleMessage = (message: DriveGeoWorkerInboundMessage) => {
  try {
    switch (message.type) {
      case 'validateRoute':
        respond(message.requestId, { type: 'validateRoute', valid: isValidDriveRouteCoordinates(message.coordinates) });
        break;
      case 'setRoute': {
        const valid = isValidDriveRouteCoordinates(message.coordinates);
        if (valid) routes.set(message.id, message.coordinates);
        else routes.delete(message.id);
        respond(message.requestId, { type: 'setRoute', valid });
        break;
      }
      case 'deleteRoute':
        respond(message.requestId, { type: 'deleteRoute', removed: routes.delete(message.id) });
        break;
      case 'clearRoutes':
        routes.clear();
        respond(message.requestId, { type: 'clearRoutes' });
        break;
      case 'getHeading': {
        const coordinates = routes.get(message.id);
        const heading = coordinates ? getRouteHeading(message.position, coordinates, message.lookAheadMeters) : null;
        respond(message.requestId, { type: 'getHeading', heading });
        break;
      }
      case 'projectMap': {
        const routePositions: MapPosition[] = [...(message.routePositions ?? [])];
        for (const routeId of message.routeIds ?? []) {
          const coordinates = routes.get(routeId);
          if (!coordinates) continue;
          for (const [longitude, latitude] of coordinates) routePositions.push({ latitude, longitude });
        }
        respond(message.requestId, {
          type: 'projectMap',
          coordinates: getDriveMapCoordinates(message.drivers, message.destination, routePositions)
        });
        break;
      }
      case 'projectRoutes': {
        const entries: { id: string; coordinates: [number, number][] }[] = [];
        for (const routeId of message.routeIds) {
          const coordinates = routes.get(routeId);
          if (coordinates) entries.push({ id: routeId, coordinates });
        }
        respond(message.requestId, {
          type: 'projectRoutes',
          projection: projectDriveRoutes(message.destination, entries)
        });
        break;
      }
    }
  } catch (error) {
    scope.postMessage({
      type: 'error',
      requestId: message.requestId,
      message: error instanceof Error ? error.message : String(error)
    });
  }
};

scope.addEventListener('message', (event) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (typeof message.requestId !== 'number') return;
  handleMessage(message);
});
