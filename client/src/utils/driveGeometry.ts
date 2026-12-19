export interface MapPosition {
  latitude: number;
  longitude: number;
}

export interface DriveDestination extends MapPosition {
  label: string;
}

export interface DriveRoute {
  coordinates: [number, number][];
  distance_m: number;
  duration_s: number;
  origin: MapPosition;
  destination: MapPosition;
  provider: 'osrm';
  updated_at: number;
}

export const DRIVE_ROUTE_MAX_POINTS = 50000;

export const validPosition = (position: any): boolean => !!position
  && typeof position.latitude === 'number' && Number.isFinite(position.latitude) && Math.abs(position.latitude) <= 90
  && typeof position.longitude === 'number' && Number.isFinite(position.longitude) && Math.abs(position.longitude) <= 180;

export const isDriveDestination = (value: unknown): value is DriveDestination => {
  if (!value || typeof value !== 'object') return false;
  const destination = value as Record<string, unknown>;
  return validPosition(destination) && typeof destination.label === 'string' && !!destination.label.trim()
    && destination.label.length <= 500 && !/[\x00-\x1f\x7f]/.test(destination.label);
};

export function isValidDriveRouteCoordinates(coordinates: unknown): coordinates is [number, number][] {
  return Array.isArray(coordinates) && coordinates.length >= 2 && coordinates.length <= DRIVE_ROUTE_MAX_POINTS
    && !coordinates.some((point: any) => !Array.isArray(point) || point.length !== 2
      || !validPosition({ longitude: point[0], latitude: point[1] }));
}

export function driveMovementDistance(a: MapPosition, b: MapPosition): number {
  const radians = Math.PI / 180;
  const haversine = Math.sin((b.latitude - a.latitude) * radians / 2) ** 2
    + Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians)
    * Math.sin((b.longitude - a.longitude) * radians / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

const EARTH_RADIUS_METERS = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const ROUTE_MAX_OFFSET_METERS = 75;

const bearingBetween = (from: MapPosition, to: MapPosition): number => {
  const latitude1 = from.latitude * DEG_TO_RAD;
  const latitude2 = to.latitude * DEG_TO_RAD;
  const longitudeDelta = (to.longitude - from.longitude) * DEG_TO_RAD;
  const y = Math.sin(longitudeDelta) * Math.cos(latitude2);
  const x = Math.cos(latitude1) * Math.sin(latitude2) - Math.sin(latitude1) * Math.cos(latitude2) * Math.cos(longitudeDelta);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
};

// Equirectangular projection of a point onto a segment; distances are approximate but stable near the driver.
const segmentProjection = (point: MapPosition, start: MapPosition, end: MapPosition) => {
  const cosLatitude = Math.cos(point.latitude * DEG_TO_RAD);
  const startX = (start.longitude - point.longitude) * cosLatitude;
  const startY = start.latitude - point.latitude;
  const deltaX = (end.longitude - start.longitude) * cosLatitude;
  const deltaY = end.latitude - start.latitude;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(startX * deltaX + startY * deltaY) / lengthSquared));
  const offsetX = startX + t * deltaX;
  const offsetY = startY + t * deltaY;
  return { t, metersSquared: (offsetX * offsetX + offsetY * offsetY) * (EARTH_RADIUS_METERS * DEG_TO_RAD) ** 2 };
};

/**
 * Estimates the direction of travel from the street route instead of the raw GPS heading.
 * The nearest point on the route is followed by a look-ahead distance, so the value only
 * changes at real corners and stays stable between noisy position fixes.
 */
export function getRouteHeading(position: MapPosition, coordinates: readonly (readonly [number, number])[], lookAheadMeters = 35): number | null {
  if (!validPosition(position) || !Array.isArray(coordinates) || coordinates.length < 2) return null;
  let best = { metersSquared: Infinity, index: 0, t: 0 };
  for (let index = 0; index < coordinates.length - 1; index++) {
    const start = { longitude: coordinates[index]![0], latitude: coordinates[index]![1] };
    const end = { longitude: coordinates[index + 1]![0], latitude: coordinates[index + 1]![1] };
    if (!validPosition(start) || !validPosition(end)) continue;
    const projection = segmentProjection(position, start, end);
    if (projection.metersSquared < best.metersSquared) best = { ...projection, index };
  }
  if (!Number.isFinite(best.metersSquared)) return null;
  // A driver too far from the (possibly stale) route should fall back to the GPS compass instead.
  if (Math.sqrt(best.metersSquared) > ROUTE_MAX_OFFSET_METERS) return null;
  const start = coordinates[best.index]!;
  const end = coordinates[best.index + 1]!;
  let cursor: MapPosition = {
    latitude: start[1] + (end[1] - start[1]) * best.t,
    longitude: start[0] + (end[0] - start[0]) * best.t,
  };
  let remaining = lookAheadMeters;
  for (let index = best.index; index < coordinates.length - 1; index++) {
    const next = coordinates[index + 1]!;
    const target = { longitude: next[0], latitude: next[1] };
    const toTarget = driveMovementDistance(cursor, target);
    if (toTarget <= 0) continue;
    if (toTarget >= remaining) {
      const ratio = remaining / toTarget;
      const lookAhead = {
        latitude: cursor.latitude + (target.latitude - cursor.latitude) * ratio,
        longitude: cursor.longitude + (target.longitude - cursor.longitude) * ratio,
      };
      return driveMovementDistance(position, lookAhead) > 1 ? bearingBetween(position, lookAhead) : null;
    }
    remaining -= toTarget;
    cursor = target;
  }
  return driveMovementDistance(position, cursor) > 1 ? bearingBetween(position, cursor) : null;
}

export const DRIVE_SELF_COLOR = '#39ff14';

// Curated neon palette assigned to drivers before generated hues; green stays reserved for the local driver.
export const DRIVE_DRIVER_COLORS = [
  '#22d3ee', '#f472b6', '#fb923c', '#a78bfa', '#facc15',
  '#60a5fa', '#f87171', '#2dd4bf', '#f0abfc', '#c084fc'
] as const;

const DRIVE_DRIVER_HUES = [187, 330, 27, 258, 48, 217, 0, 172, 292, 271];
const DRIVE_SELF_HUE = 110;

const hueDistance = (a: number, b: number): number => {
  const distance = Math.abs(a - b) % 360;
  return distance > 180 ? 360 - distance : distance;
};

const colorHue = (color: string): number | null => {
  if (color === DRIVE_SELF_COLOR) return DRIVE_SELF_HUE;
  const paletteIndex = (DRIVE_DRIVER_COLORS as readonly string[]).indexOf(color);
  if (paletteIndex >= 0) return DRIVE_DRIVER_HUES[paletteIndex]!;
  const match = /^hsl\(\s*(\d+(?:\.\d+)?)/.exec(color);
  return match ? Number(match[1]) : null;
};

// Assigns the next most distinguishable color for a driver, generating spaced hues once the palette is exhausted.
export function pickDriveColor(usedColors: ReadonlySet<string>, isSelf: boolean): string {
  if (isSelf) return DRIVE_SELF_COLOR;
  const available = (DRIVE_DRIVER_COLORS as readonly string[]).find((color) => !usedColors.has(color));
  if (available) return available;
  const usedHues = [DRIVE_SELF_HUE];
  for (const color of usedColors) {
    const hue = colorHue(color);
    if (hue !== null) usedHues.push(hue);
  }
  let bestHue = 0;
  let bestDistance = -1;
  for (let hue = 0; hue < 360; hue += 2) {
    const distance = usedHues.reduce((minimum, used) => Math.min(minimum, hueDistance(hue, used)), 180);
    if (distance > bestDistance) {
      bestDistance = distance;
      bestHue = hue;
    }
  }
  return `hsl(${bestHue} 90% 60%)`;
}

export function rankDriveParticipants<T extends { id: string }>(participants: T[], locations: ReadonlyMap<string, MapPosition>, destination: MapPosition | null) {
  const entries = participants.map((participant) => {
    const location = locations.get(participant.id);
    return { participant, rank: null as number | null,
      distance_m: destination && validPosition(destination) && location && validPosition(location)
        ? driveMovementDistance(location, destination) : null };
  });
  if (!destination) return entries;
  entries.sort((a, b) => {
    if (a.distance_m === null) return b.distance_m === null ? 0 : 1;
    if (b.distance_m === null) return -1;
    return a.distance_m - b.distance_m || (a.participant.id < b.participant.id ? -1 : a.participant.id > b.participant.id ? 1 : 0);
  });
  let rank = 0;
  for (const entry of entries) if (entry.distance_m !== null) entry.rank = ++rank;
  return entries;
}

export const getDriveMapCoordinates = (drivers: MapPosition[], destination: MapPosition | null, routePositions: MapPosition[] = []): [number, number][] => {
  const positions = [...drivers, ...(destination ? [destination] : []), ...routePositions];
  const longitudes = positions.map((point) => (point.longitude + 360) % 360).sort((a, b) => a - b);
  let startLongitude = longitudes[0] ?? 0;
  let largestGap = -1;
  // Include the destination when finding the smallest longitude span, including date-line crossings.
  for (let index = 0; index < longitudes.length; index++) {
    const next = longitudes[(index + 1) % longitudes.length]! + (index === longitudes.length - 1 ? 360 : 0);
    const gap = next - longitudes[index]!;
    if (gap > largestGap) {
      largestGap = gap;
      startLongitude = next % 360;
    }
  }
  return positions.map((point) => {
    let longitude = (point.longitude + 360) % 360;
    if (longitude < startLongitude) longitude += 360;
    return [point.latitude, longitude];
  });
};

export type DriveRouteGeometryEntry = {
  id: string;
  coordinates: readonly (readonly [number, number])[];
};

export type DriveRouteProjection = {
  target: [number, number] | undefined;
  paths: { id: string; coordinates: [number, number][] }[];
  bounds: [number, number][];
  centerLongitude: number;
};

export function projectDriveRoutes(destination: MapPosition | null, routes: readonly DriveRouteGeometryEntry[]): DriveRouteProjection {
  const positions = routes.flatMap((route) => route.coordinates.map(([longitude, latitude]) => ({ latitude, longitude })));
  const coordinates = getDriveMapCoordinates([], destination, positions);
  const paths: { id: string; coordinates: [number, number][] }[] = [];
  let offset = destination ? 1 : 0;
  for (const route of routes) {
    paths.push({ id: route.id, coordinates: coordinates.slice(offset, offset + route.coordinates.length) });
    offset += route.coordinates.length;
  }
  let minLatitude = Infinity, maxLatitude = -Infinity, minLongitude = Infinity, maxLongitude = -Infinity;
  for (const [latitude, longitude] of coordinates) {
    minLatitude = Math.min(minLatitude, latitude);
    maxLatitude = Math.max(maxLatitude, latitude);
    minLongitude = Math.min(minLongitude, longitude);
    maxLongitude = Math.max(maxLongitude, longitude);
  }
  const bounds: [number, number][] = coordinates.length ? [
    [minLatitude, minLongitude], [minLatitude, maxLongitude], [maxLatitude, minLongitude], [maxLatitude, maxLongitude]
  ] : [];
  return {
    target: coordinates[0],
    paths,
    bounds,
    centerLongitude: coordinates.length ? (minLongitude + maxLongitude) / 2 : 0
  };
}
