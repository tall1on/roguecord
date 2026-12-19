import {
  mergeDriveTrackLeaderboardEntries,
  sortDriveTracks,
  validateLeaderboardEntries,
  validateTrackList,
  type DriveTrack,
  type DriveTrackLeaderboardEntry
} from '../utils/driveTracksCore';

export type DriveTracksWorkerInboundMessage =
  | { type: 'validateTrackList'; requestId: number; tracks: unknown }
  | { type: 'validateLeaderboardPage'; requestId: number; entries: unknown }
  | { type: 'sortTracks'; requestId: number; tracks: readonly DriveTrack[] }
  | { type: 'mergeLeaderboard'; requestId: number; existing: readonly DriveTrackLeaderboardEntry[]; incoming: readonly DriveTrackLeaderboardEntry[] };

export type DriveTracksWorkerResult =
  | { type: 'validateTrackList'; valid: boolean; tracks: DriveTrack[] }
  | { type: 'validateLeaderboardPage'; valid: boolean }
  | { type: 'sortTracks'; tracks: DriveTrack[] }
  | { type: 'mergeLeaderboard'; entries: DriveTrackLeaderboardEntry[] };

export type DriveTracksWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: DriveTracksWorkerResult }
  | { type: 'error'; requestId: number; message: string };

type DedicatedWorkerScope = {
  postMessage: (message: DriveTracksWorkerOutboundMessage) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<DriveTracksWorkerInboundMessage>) => void) => void
};

const scope = self as unknown as DedicatedWorkerScope;

const respond = (requestId: number, result: DriveTracksWorkerResult) => {
  scope.postMessage({ type: 'result', requestId, result });
};

const handleMessage = (message: DriveTracksWorkerInboundMessage) => {
  try {
    switch (message.type) {
      case 'validateTrackList':
        respond(message.requestId, { type: 'validateTrackList', ...validateTrackList(message.tracks) });
        return;
      case 'validateLeaderboardPage':
        respond(message.requestId, { type: 'validateLeaderboardPage', valid: validateLeaderboardEntries(message.entries) });
        return;
      case 'sortTracks':
        if (!Array.isArray(message.tracks)) throw new Error('Invalid track list');
        respond(message.requestId, { type: 'sortTracks', tracks: sortDriveTracks(message.tracks) });
        return;
      case 'mergeLeaderboard':
        if (!Array.isArray(message.existing) || !Array.isArray(message.incoming)) throw new Error('Invalid leaderboard entries');
        respond(message.requestId, { type: 'mergeLeaderboard', entries: mergeDriveTrackLeaderboardEntries(message.existing, message.incoming) });
        return;
      default:
        throw new Error('Unsupported drive tracks worker request');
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
