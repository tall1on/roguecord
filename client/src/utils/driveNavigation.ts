import { watch } from 'vue';
import {
  DRIVE_ROUTE_MAX_POINTS,
  isDriveDestination,
  validPosition,
  type DriveDestination,
  type DriveRoute,
  type MapPosition
} from './driveGeometry';
import { validateDriveRouteCoordinates } from './driveGeoWorkerClient';

export * from './driveGeometry';

type NavigationMessage = { type: string; payload: any };

export interface DriveNavigationTransport {
  isConnected: boolean;
  activeConnectionId: string | null;
  currentUser: { id: string } | null;
  addMessageListener: (listener: (message: NavigationMessage) => void) => void;
  removeMessageListener: (listener: (message: NavigationMessage) => void) => void;
  send: (type: string, payload: any) => void;
}

let nextRequestId = 0;

export const requestDriveMessage = (
  transport: DriveNavigationTransport, type: string, responseType: string, channelId: string | null,
  payload: Record<string, unknown>, signal: AbortSignal, timeoutMs: number
): Promise<any> => {
  if (signal.aborted) return Promise.reject(new DOMException('Navigation request cancelled', 'AbortError'));
  const connectionId = transport.activeConnectionId;
  const userId = transport.currentUser?.id;
  if (!transport.isConnected || !connectionId || !userId) return Promise.reject(new Error('Connect to the guild before requesting navigation.'));
  const requestId = `drive-${Date.now().toString(36)}-${++nextRequestId}`;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, result?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopWatching();
      signal.removeEventListener('abort', abort);
      transport.removeMessageListener(listener);
      if (error) reject(error);
      else resolve(result);
    };
    const abort = () => finish(new DOMException('Navigation request cancelled', 'AbortError'));
    const listener = (message: NavigationMessage) => {
      if (message.type === 'authenticated') {
        finish(new Error('The guild authentication changed. Please try again.'));
        return;
      }
      if (message.payload?.request_id !== requestId || transport.activeConnectionId !== connectionId || transport.currentUser?.id !== userId) return;
      if (message.type === 'error') {
        finish(new Error(typeof message.payload.message === 'string' ? message.payload.message : 'Navigation request failed.'));
      } else if (message.type === responseType && (channelId === null || message.payload.channel_id === channelId)) {
        finish(typeof message.payload.error === 'string' ? new Error(message.payload.error) : null, message.payload);
      }
    };
    const timer = setTimeout(() => finish(new Error('Navigation request timed out. Please try again.')), timeoutMs);
    const stopWatching = watch(() => [transport.isConnected, transport.activeConnectionId, transport.currentUser?.id], () => {
      if (!transport.isConnected || transport.activeConnectionId !== connectionId || transport.currentUser?.id !== userId) {
        finish(new Error('The guild connection changed. Please try again.'));
      }
    }, { flush: 'sync' });
    transport.addMessageListener(listener);
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (signal.aborted) abort();
      else transport.send(type, { ...payload, request_id: requestId, ...(channelId ? { channel_id: channelId } : {}) });
    } catch {
      finish(new Error('Could not send the navigation request.'));
    }
  });
};

export const setDriveDestination = async (
  transport: DriveNavigationTransport, channelId: string, destination: DriveDestination | null, signal: AbortSignal
): Promise<DriveDestination | null> => {
  if (destination !== null && !isDriveDestination(destination)) throw new Error('Choose a valid room destination.');
  const response = await requestDriveMessage(transport, 'drive_set_destination', 'drive_destination_set', channelId, {
    destination: destination ? { latitude: destination.latitude, longitude: destination.longitude, label: destination.label } : null
  }, signal, 10000);
  if (response.destination !== null && !isDriveDestination(response.destination)) throw new Error('Invalid room destination response.');
  return response.destination;
};

export const searchDriveDestinations = async (
  transport: DriveNavigationTransport, channelId: string, query: string, signal: AbortSignal
): Promise<DriveDestination[]> => {
  const address = query.trim();
  if (address.length < 2 || address.length > 250) throw new Error('Enter an address between 2 and 250 characters.');
  const response = await requestDriveMessage(transport, 'drive_search_destinations', 'drive_destinations', channelId, { query: address }, signal, 20000);
  if (!Array.isArray(response.destinations) || response.destinations.length > 5
    || response.destinations.some((entry: any) => !validPosition(entry) || typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > 2000)) {
    throw new Error('Address search returned an invalid response.');
  }
  return response.destinations;
};

export const getDriveRoute = async (
  transport: DriveNavigationTransport, channelId: string, userId: string, destination: MapPosition, signal: AbortSignal, personal = false
): Promise<DriveRoute> => {
  if (!validPosition(destination)) throw new Error('Choose a valid destination.');
  const response = await requestDriveMessage(transport, 'drive_get_route', 'drive_route', channelId, {
    user_id: userId, destination: { latitude: destination.latitude, longitude: destination.longitude }, ...(personal ? { personal: true } : {})
  }, signal, 60000);
  const route = response.route;
  if (response.user_id !== userId || !route || route.provider !== 'osrm'
    || !validPosition(route.origin) || !validPosition(route.destination)
    || Math.abs(route.destination.latitude - destination.latitude) > 0.00001 || Math.abs(route.destination.longitude - destination.longitude) > 0.00001
    || typeof route.distance_m !== 'number' || !Number.isFinite(route.distance_m) || route.distance_m < 0
    || typeof route.duration_s !== 'number' || !Number.isFinite(route.duration_s) || route.duration_s < 0
    || typeof route.updated_at !== 'number' || !Number.isFinite(route.updated_at) || route.updated_at < 0
    || !Array.isArray(route.coordinates) || route.coordinates.length < 2 || route.coordinates.length > DRIVE_ROUTE_MAX_POINTS
    || !(await validateDriveRouteCoordinates(route.coordinates))) {
    throw new Error('The routing service returned an invalid street route.');
  }
  return route;
};
