import { requestDriveMessage, type DriveNavigationTransport } from './driveNavigation';
import {
  isDriveTrack,
  TRACK_CHECKPOINT_MAX,
  TRACK_NAME_MAX,
  validateLeaderboardEntries,
  validateTrackList,
  validTrackCoordinates,
  type DriveTrack,
  type DriveTrackInput,
  type DriveTrackLeaderboardEntry,
  type DriveTrackVote
} from './driveTracksCore';
import {
  isDriveTracksWorkerAvailable,
  validateLeaderboardPageInWorker,
  validateTrackListInWorker
} from './driveTracksWorkerClient';

export * from './driveTracksCore';

export function formatDriveDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatDriveSpeed(metersPerSecond: number | null): string {
  return metersPerSecond === null ? '—' : `${(metersPerSecond * 3.6).toFixed(1)} km/h`;
}

export function formatDriveDistance(meters: number): string {
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

const validateTrackListResponse = async (tracks: unknown): Promise<{ valid: boolean; tracks: DriveTrack[] }> => {
  if (isDriveTracksWorkerAvailable()) {
    try {
      return await validateTrackListInWorker(tracks);
    } catch (_error) {
      // Fall back to synchronous validation when the worker fails.
    }
  }
  return validateTrackList(tracks);
};

const validateLeaderboardPageResponse = async (entries: unknown): Promise<boolean> => {
  if (isDriveTracksWorkerAvailable()) {
    try {
      return await validateLeaderboardPageInWorker(entries);
    } catch (_error) {
      // Fall back to synchronous validation when the worker fails.
    }
  }
  return validateLeaderboardEntries(entries);
};

const requireTrack = (value: unknown): DriveTrack => {
  if (!isDriveTrack(value)) throw new Error('The server returned an invalid track.');
  return value;
};

export const listDriveTracks = async (transport: DriveNavigationTransport, signal: AbortSignal): Promise<DriveTrack[]> => {
  const response = await requestDriveMessage(transport, 'drive_tracks_list', 'drive_tracks', null, {}, signal, 15000);
  const validation = await validateTrackListResponse(response.tracks);
  if (!validation.valid) throw new Error('The server returned an invalid track list.');
  return validation.tracks;
};

export type DriveTrackLeaderboardPage = {
  entries: DriveTrackLeaderboardEntry[];
  total: number;
  hasMore: boolean;
};

export const getDriveTrackLeaderboard = async (
  transport: DriveNavigationTransport, trackId: string, signal: AbortSignal,
  options: { allTimes?: boolean; offset?: number } = {}
): Promise<DriveTrackLeaderboardPage> => {
  const allTimes = options.allTimes === true;
  const offset = Number.isFinite(options.offset) ? Math.max(0, Math.trunc(options.offset as number)) : 0;
  const response = await requestDriveMessage(
    transport, 'drive_track_leaderboard', 'drive_track_leaderboard', null,
    { track_id: trackId, all_times: allTimes, offset }, signal, allTimes ? 60000 : 15000
  );
  const entriesValid = await validateLeaderboardPageResponse(response.entries);
  if (!entriesValid
    || typeof response.total !== 'number' || !Number.isFinite(response.total) || response.total < 0
    || typeof response.has_more !== 'boolean') {
    throw new Error('The server returned an invalid leaderboard.');
  }
  const entries = (response.entries as DriveTrackLeaderboardEntry[]).map((entry) => ({
    ...entry,
    has_recording: entry.has_recording === true
  }));
  return { entries, total: Number(response.total), hasMore: response.has_more };
};

export type DriveRecordingUrl = {
  url: string;
  fileName: string;
  mimeType: string | null;
};

/** Resolves a short-lived, download-disposition URL for a run's camera recording. */
export const getDriveRecordingUrl = async (
  transport: DriveNavigationTransport, runId: string, signal: AbortSignal
): Promise<DriveRecordingUrl> => {
  const response = await requestDriveMessage(
    transport, 'drive_recording_url', 'drive_recording_url', null, { run_id: runId }, signal, 15000
  );
  if (typeof response.url !== 'string' || !response.url
    || typeof response.file_name !== 'string' || !response.file_name) {
    throw new Error('The server returned an invalid recording link.');
  }
  return {
    url: response.url,
    fileName: response.file_name,
    mimeType: typeof response.mime_type === 'string' ? response.mime_type : null
  };
};

/** Whether the server already stores a recording for this run (used to make upload retries idempotent). */
export const getDriveRecordingStatus = async (
  transport: DriveNavigationTransport, runId: string, signal: AbortSignal
): Promise<boolean> => {
  const response = await requestDriveMessage(
    transport, 'drive_recording_status', 'drive_recording_status', null, { run_id: runId }, signal, 15000
  );
  return response.has_recording === true;
};

export const saveDriveTrack = async (
  transport: DriveNavigationTransport, input: DriveTrackInput, trackId: string | null, signal: AbortSignal
): Promise<DriveTrack> => {
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > TRACK_NAME_MAX) throw new Error(`Give the track a name of 1 to ${TRACK_NAME_MAX} characters.`);
  if (!validTrackCoordinates(input.start)) throw new Error('Set a start point on the map.');
  if (!validTrackCoordinates(input.end)) throw new Error('Set an end point on the map.');
  if (input.checkpoints.length > TRACK_CHECKPOINT_MAX) throw new Error(`A track supports at most ${TRACK_CHECKPOINT_MAX} checkpoints.`);
  const response = await requestDriveMessage(
    transport, trackId ? 'drive_track_update' : 'drive_track_create', 'drive_track_saved', null,
    {
      name,
      start: { latitude: input.start.latitude, longitude: input.start.longitude },
      checkpoints: input.checkpoints.map((checkpoint) => ({ latitude: checkpoint.latitude, longitude: checkpoint.longitude, name: checkpoint.name })),
      end: { latitude: input.end.latitude, longitude: input.end.longitude },
      ...(trackId ? { track_id: trackId } : {})
    },
    signal, 20000
  );
  return requireTrack(response.track);
};

export const deleteDriveTrack = async (transport: DriveNavigationTransport, trackId: string, signal: AbortSignal): Promise<void> => {
  await requestDriveMessage(transport, 'drive_track_delete', 'drive_track_deleted', null, { track_id: trackId }, signal, 15000);
};

export const voteDriveTrack = async (
  transport: DriveNavigationTransport, trackId: string, value: DriveTrackVote | 0, signal: AbortSignal
): Promise<{ up: number; down: number; mine: DriveTrackVote | 0 }> => {
  const response = await requestDriveMessage(transport, 'drive_track_vote', 'drive_track_vote', null, { track_id: trackId, value }, signal, 15000);
  if (typeof response.up !== 'number' || typeof response.down !== 'number'
    || (response.mine !== 1 && response.mine !== -1 && response.mine !== 0)) throw new Error('The server returned an invalid vote result.');
  return { up: response.up, down: response.down, mine: response.mine };
};
