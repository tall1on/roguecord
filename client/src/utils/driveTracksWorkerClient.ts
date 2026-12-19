import type {
  DriveTracksWorkerInboundMessage,
  DriveTracksWorkerOutboundMessage,
  DriveTracksWorkerResult
} from '../workers/driveTracksWorker';
import type { DriveTrack, DriveTrackLeaderboardEntry } from './driveTracksCore';

type PendingRequest = {
  resolve: (result: DriveTracksWorkerResult) => void
  reject: (reason: unknown) => void
};

type ResultType = DriveTracksWorkerResult['type'];
type ResultFor<T extends ResultType> = Extract<DriveTracksWorkerResult, { type: T }>;

let worker: Worker | null = null;
let workerUnavailable = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

const rejectAllPendingRequests = (reason: Error) => {
  const pending = Array.from(pendingRequests.values());
  pendingRequests.clear();
  for (const request of pending) request.reject(reason);
};

const handleWorkerMessage = (event: MessageEvent<DriveTracksWorkerOutboundMessage>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  const pending = pendingRequests.get(message.requestId);
  if (!pending) return;
  pendingRequests.delete(message.requestId);
  if (message.type === 'result') {
    pending.resolve(message.result);
    return;
  }
  pending.reject(new Error(message.message || 'Drive tracks worker request failed'));
};

const detachWorker = () => {
  const currentWorker = worker;
  worker = null;
  if (!currentWorker) return;
  currentWorker.removeEventListener('message', handleWorkerMessage as EventListener);
  currentWorker.removeEventListener('error', handleWorkerFailure);
  currentWorker.removeEventListener('messageerror', handleWorkerFailure);
  try { currentWorker.terminate(); } catch (_error) {}
};

const handleWorkerFailure = (event?: Event) => {
  event?.preventDefault?.();
  workerUnavailable = true;
  rejectAllPendingRequests(new Error('Drive tracks worker failed'));
  detachWorker();
};

const ensureWorker = (): Worker | null => {
  if (workerUnavailable) return null;
  if (worker) return worker;
  if (typeof Worker === 'undefined') {
    workerUnavailable = true;
    return null;
  }
  try {
    const created = new Worker(new URL('../workers/driveTracksWorker.ts', import.meta.url), {
      type: 'module',
      name: 'drive-tracks'
    });
    created.addEventListener('message', handleWorkerMessage as EventListener);
    created.addEventListener('error', handleWorkerFailure);
    created.addEventListener('messageerror', handleWorkerFailure);
    worker = created;
    return created;
  } catch (_error) {
    workerUnavailable = true;
    return null;
  }
};

const requestWorker = <T extends ResultType>(
  expectedType: T,
  buildRequest: (requestId: number) => DriveTracksWorkerInboundMessage
): Promise<ResultFor<T>> => {
  const activeWorker = ensureWorker();
  if (!activeWorker) return Promise.reject(new Error('Drive tracks worker unavailable'));
  const requestId = nextRequestId;
  nextRequestId += 1;
  return new Promise<ResultFor<T>>((resolve, reject) => {
    pendingRequests.set(requestId, {
      resolve: (result) => {
        if (result.type !== expectedType) {
          reject(new Error('Unexpected drive tracks worker response'));
          return;
        }
        resolve(result as ResultFor<T>);
      },
      reject
    });
    try {
      activeWorker.postMessage(buildRequest(requestId));
    } catch (error) {
      pendingRequests.delete(requestId);
      reject(error);
    }
  });
};

export const isDriveTracksWorkerAvailable = (): boolean => !workerUnavailable && typeof Worker !== 'undefined';

export async function validateTrackListInWorker(tracks: unknown): Promise<{ valid: boolean; tracks: DriveTrack[] }> {
  const result = await requestWorker('validateTrackList', (requestId) => ({ type: 'validateTrackList', requestId, tracks }));
  if (typeof result.valid !== 'boolean' || !Array.isArray(result.tracks)) {
    throw new Error('Invalid drive tracks worker track list response');
  }
  return { valid: result.valid, tracks: result.tracks };
}

export async function validateLeaderboardPageInWorker(entries: unknown): Promise<boolean> {
  const result = await requestWorker('validateLeaderboardPage', (requestId) => ({ type: 'validateLeaderboardPage', requestId, entries }));
  if (typeof result.valid !== 'boolean') {
    throw new Error('Invalid drive tracks worker leaderboard response');
  }
  return result.valid;
}

export async function sortDriveTracksInWorker(tracks: readonly DriveTrack[]): Promise<DriveTrack[]> {
  const result = await requestWorker('sortTracks', (requestId) => ({ type: 'sortTracks', requestId, tracks }));
  if (!Array.isArray(result.tracks)) {
    throw new Error('Invalid drive tracks worker sort response');
  }
  return result.tracks;
}

export async function mergeLeaderboardInWorker(
  existing: readonly DriveTrackLeaderboardEntry[], incoming: readonly DriveTrackLeaderboardEntry[]
): Promise<DriveTrackLeaderboardEntry[]> {
  const result = await requestWorker('mergeLeaderboard', (requestId) => ({
    type: 'mergeLeaderboard', requestId, existing, incoming
  }));
  if (!Array.isArray(result.entries)) {
    throw new Error('Invalid drive tracks worker leaderboard merge response');
  }
  return result.entries;
}

export function disposeDriveTracksWorker(): void {
  rejectAllPendingRequests(new Error('Drive tracks worker disposed'));
  detachWorker();
}
