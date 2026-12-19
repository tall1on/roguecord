import { getRouteHeading, type MapPosition } from './driveGeometry';

export type DriveTrackGateKind = 'start' | 'checkpoint' | 'end';
export type DriveTrackCheckpoint = MapPosition & { name: string | null };
export type DriveTrackPayload = {
  start: MapPosition;
  checkpoints: DriveTrackCheckpoint[];
  end: MapPosition;
};
export type DriveTrackGate = MapPosition & { kind: DriveTrackGateKind; index: number; name: string };
export type DriveTrackVote = 1 | -1;
export type DriveTrack = {
  id: string;
  family_id: string;
  name: string;
  version: number;
  owner_id: string;
  payload: DriveTrackPayload;
  distance_m: number;
  up: number;
  down: number;
  mine: DriveTrackVote | 0;
  created_at: number;
  updated_at: number;
};
export type DriveTrackRunStatus = 'active' | 'finished' | 'abandoned';
export type DriveTrackRun = {
  id: string;
  track_id: string;
  user_id: string;
  channel_id: string;
  started_at: number;
  finished_at: number | null;
  next_gate: number;
  gates_total: number;
  gate_times: number[];
  distance_m: number;
  duration_ms: number | null;
  avg_speed_mps: number | null;
  max_speed_mps: number | null;
  status: DriveTrackRunStatus;
  updated_at: number;
};
export type DriveTrackInput = {
  name: string;
  start: MapPosition;
  checkpoints: DriveTrackCheckpoint[];
  end: MapPosition;
};

export type DriveTrackLeaderboardEntry = {
  user_id: string;
  run_id: string;
  duration_ms: number;
  avg_speed_mps: number | null;
  max_speed_mps: number | null;
  distance_m: number;
  finished_at: number;
  has_recording: boolean;
};

export const TRACK_NAME_MAX = 80;
export const TRACK_CHECKPOINT_MAX = 50;
export const CHECKPOINT_NAME_MAX = 64;
export const DRIVE_TRACK_LIST_MAX = 500;
export const DRIVE_TRACK_LEADERBOARD_PAGE_SIZE = 50;

export const validTrackCoordinates = (value: unknown): value is MapPosition => {
  if (!value || typeof value !== 'object') return false;
  const { latitude, longitude } = value as MapPosition;
  return typeof latitude === 'number' && Number.isFinite(latitude) && Math.abs(latitude) <= 90
    && typeof longitude === 'number' && Number.isFinite(longitude) && Math.abs(longitude) <= 180;
};

export const isDriveTrackPayload = (value: unknown): value is DriveTrackPayload => {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Partial<DriveTrackPayload>;
  if (!validTrackCoordinates(payload.start) || !validTrackCoordinates(payload.end)) return false;
  if (!Array.isArray(payload.checkpoints) || payload.checkpoints.length > TRACK_CHECKPOINT_MAX) return false;
  return payload.checkpoints.every((checkpoint) => validTrackCoordinates(checkpoint)
    && (checkpoint.name === null || (typeof checkpoint.name === 'string' && checkpoint.name.length <= CHECKPOINT_NAME_MAX)));
};

export const isDriveTrack = (value: unknown): value is DriveTrack => {
  if (!value || typeof value !== 'object') return false;
  const track = value as Partial<DriveTrack>;
  return typeof track.id === 'string' && track.id.length > 0 && track.id.length <= 128
    && typeof track.family_id === 'string' && track.family_id.length > 0
    && typeof track.name === 'string' && track.name.length > 0 && track.name.length <= TRACK_NAME_MAX + 8
    && typeof track.version === 'number' && Number.isInteger(track.version) && track.version >= 1
    && typeof track.owner_id === 'string' && track.owner_id.length > 0
    && isDriveTrackPayload(track.payload)
    && typeof track.distance_m === 'number' && Number.isFinite(track.distance_m) && track.distance_m >= 0
    && typeof track.up === 'number' && Number.isInteger(track.up) && track.up >= 0
    && typeof track.down === 'number' && Number.isInteger(track.down) && track.down >= 0
    && (track.mine === 1 || track.mine === -1 || track.mine === 0)
    && typeof track.created_at === 'number' && typeof track.updated_at === 'number';
};

export const isDriveTrackRun = (value: unknown): value is DriveTrackRun => {
  if (!value || typeof value !== 'object') return false;
  const run = value as Partial<DriveTrackRun>;
  return typeof run.id === 'string' && typeof run.track_id === 'string' && typeof run.user_id === 'string'
    && typeof run.channel_id === 'string'
    && typeof run.started_at === 'number'
    && (run.finished_at === null || typeof run.finished_at === 'number')
    && typeof run.next_gate === 'number' && Number.isInteger(run.next_gate) && run.next_gate >= 0
    && typeof run.gates_total === 'number' && Number.isInteger(run.gates_total) && run.gates_total >= 2
    && Array.isArray(run.gate_times) && run.gate_times.every((entry) => typeof entry === 'number')
    && typeof run.distance_m === 'number'
    && (run.duration_ms === null || typeof run.duration_ms === 'number')
    && (run.avg_speed_mps === null || typeof run.avg_speed_mps === 'number')
    && (run.max_speed_mps === null || typeof run.max_speed_mps === 'number')
    && (run.status === 'active' || run.status === 'finished' || run.status === 'abandoned');
};

/** Strips the server-appended version suffix so the editor shows the family base name. */
export function displayTrackBaseName(name: string): string {
  return name.replace(/\s+V\d+$/, '');
}

export const isDriveTrackLeaderboardEntry = (value: unknown): value is DriveTrackLeaderboardEntry => {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<DriveTrackLeaderboardEntry>;
  return typeof entry.user_id === 'string' && entry.user_id.length > 0
    && typeof entry.run_id === 'string' && entry.run_id.length > 0
    && typeof entry.duration_ms === 'number' && Number.isFinite(entry.duration_ms) && entry.duration_ms > 0
    && (entry.avg_speed_mps === null || (typeof entry.avg_speed_mps === 'number' && Number.isFinite(entry.avg_speed_mps) && entry.avg_speed_mps >= 0))
    && (entry.max_speed_mps === null || (typeof entry.max_speed_mps === 'number' && Number.isFinite(entry.max_speed_mps) && entry.max_speed_mps >= 0))
    && typeof entry.distance_m === 'number' && Number.isFinite(entry.distance_m) && entry.distance_m >= 0
    && typeof entry.finished_at === 'number' && Number.isFinite(entry.finished_at)
    && (entry.has_recording === undefined || typeof entry.has_recording === 'boolean');
};

export const validateTrackList = (tracks: unknown): { valid: boolean; tracks: DriveTrack[] } => {
  if (!Array.isArray(tracks) || tracks.length > DRIVE_TRACK_LIST_MAX
    || !tracks.every((track: unknown) => isDriveTrack(track))) {
    return { valid: false, tracks: [] };
  }
  return { valid: true, tracks: tracks as DriveTrack[] };
};

export const validateLeaderboardEntries = (entries: unknown): boolean => {
  return Array.isArray(entries) && entries.length <= DRIVE_TRACK_LEADERBOARD_PAGE_SIZE
    && entries.every((entry: unknown) => isDriveTrackLeaderboardEntry(entry));
};

export function trackGates(payload: DriveTrackPayload): DriveTrackGate[] {
  const gates: DriveTrackGate[] = [{ ...payload.start, kind: 'start', index: 0, name: 'Start' }];
  payload.checkpoints.forEach((checkpoint, index) => {
    gates.push({ latitude: checkpoint.latitude, longitude: checkpoint.longitude, kind: 'checkpoint', index: index + 1, name: checkpoint.name ?? `Checkpoint ${index + 1}` });
  });
  gates.push({ ...payload.end, kind: 'end', index: gates.length, name: 'Finish' });
  return gates;
}

/** [longitude, latitude] pairs consumed by getRouteHeading and the routing geometry helpers. */
export function trackRouteCoordinates(gates: readonly DriveTrackGate[]): [number, number][] {
  return gates.map((gate) => [gate.longitude, gate.latitude]);
}

/** Follows the planned track instead of the raw GPS compass while a track is active. */
export function getTrackHeading(position: MapPosition, gates: readonly DriveTrackGate[], lookAheadMeters = 40): number | null {
  return getRouteHeading(position, trackRouteCoordinates(gates), lookAheadMeters);
}

export function distanceToGate(position: MapPosition, gate: MapPosition): number {
  const radians = Math.PI / 180;
  const haversine = Math.sin((gate.latitude - position.latitude) * radians / 2) ** 2
    + Math.cos(position.latitude * radians) * Math.cos(gate.latitude * radians)
    * Math.sin((gate.longitude - position.longitude) * radians / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

export const compareDriveTracks = (a: DriveTrack, b: DriveTrack): number => {
  return (b.up - b.down) - (a.up - a.down) || b.updated_at - a.updated_at;
};

export const sortDriveTracks = (tracks: readonly DriveTrack[]): DriveTrack[] => {
  return [...tracks].sort(compareDriveTracks);
};

export const compareDriveTrackLeaderboardEntries = (
  a: DriveTrackLeaderboardEntry, b: DriveTrackLeaderboardEntry
): number => {
  return a.duration_ms - b.duration_ms || a.finished_at - b.finished_at
    || (a.run_id < b.run_id ? -1 : a.run_id > b.run_id ? 1 : 0);
};

export const mergeDriveTrackLeaderboardEntries = (
  existing: readonly DriveTrackLeaderboardEntry[], incoming: readonly DriveTrackLeaderboardEntry[]
): DriveTrackLeaderboardEntry[] => {
  const seen = new Set<string>();
  const merged: DriveTrackLeaderboardEntry[] = [];
  for (const entry of existing) {
    if (seen.has(entry.run_id)) continue;
    seen.add(entry.run_id);
    merged.push(entry);
  }
  for (const entry of incoming) {
    if (seen.has(entry.run_id)) continue;
    seen.add(entry.run_id);
    merged.push(entry);
  }
  return merged.sort(compareDriveTrackLeaderboardEntries);
};
