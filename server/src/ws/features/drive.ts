import type { DriveTrackRun } from '../../driveTracks';
import { rooms } from '../../mediasoup';
import type { ClientConnection } from '../connectionManager';
import { driveParticipants, validDriveId } from '../drive';
import { handleDriveNavigation } from '../driveNavigation';
import { trackRecordings } from '../driveTrackRecordingsRuntime';
import { driveTracksStore, handleDriveTracks, observeDriveLocation } from '../driveTracks';
import type { Handler, HandlerMap } from '../registry';
import { isRoomPeerOwned } from '../shared/voiceRooms';

const handleSetDestination = (client: ClientConnection, payload: any) => {
  const identifiers = {
    request_id: validDriveId(payload?.request_id) ? payload.request_id : null,
    channel_id: validDriveId(payload?.channel_id) ? payload.channel_id : null
  };
  let result: Record<string, unknown>;
  try {
    if (!identifiers.request_id || !identifiers.channel_id) throw new Error('Invalid request identifiers');
    const room = rooms.get(identifiers.channel_id);
    const peer = client.userId && room ? room.peers.get(client.userId) : undefined;
    if (!client.userId || room?.type !== 'drive' || !peer || !isRoomPeerOwned(room, client, peer)
      || !driveParticipants.owns(identifiers.channel_id, client)) throw new Error('Join the drive channel before selecting a destination');
    result = { destination: driveParticipants.setDestination(identifiers.channel_id, client, payload.destination) };
  } catch (error) {
    result = { error: error instanceof Error ? error.message : 'Drive destination could not be set. Please try again' };
  }
  if (client.ws.readyState === 1) client.ws.send(JSON.stringify({ type: 'drive_destination_set', payload: { ...identifiers, ...result } }));
};

const handleLocationUpdate = async (client: ClientConnection, payload: any) => {
  const driveRoom = rooms.get(payload?.channel_id);
  const drivePeer = client.userId && driveRoom ? driveRoom.peers.get(client.userId) : undefined;
  if (!client.userId || driveRoom?.type !== 'drive' || !drivePeer || !isRoomPeerOwned(driveRoom, client, drivePeer)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Join the drive channel before sharing location' } }));
    return;
  }
  const location = driveParticipants.update(payload?.channel_id, client, payload?.location);
  if (!location) return;
  // Track timing is best-effort; a timing failure must never drop a GPS update.
  const changedRuns = await observeDriveLocation(payload.channel_id, client.userId, {
    latitude: location.latitude, longitude: location.longitude, accuracy: location.accuracy, speed: location.speed
  }).catch<DriveTrackRun[]>(() => []);
  // autoTrack only returns *changed* runs, so merge the full active set or an ordinary
  // GPS tick would look like the run had ended and stop the recording.
  const activeRuns = await driveTracksStore.getActiveRuns(payload.channel_id, client.userId).catch<DriveTrackRun[]>(() => []);
  trackRecordings.sync(payload.channel_id, client.userId, [...changedRuns, ...activeRuns]);
};

const navigation: Handler = (client, payload, type) => handleDriveNavigation(client, type, payload);
const tracks: Handler = (client, payload, type) => handleDriveTracks(client, type, payload);

/** Message types this module answers. */
export const driveHandlers: HandlerMap = {
  drive_search_destinations: navigation,
  drive_get_route: navigation,
  drive_track_leaderboard: tracks,
  drive_tracks_list: tracks,
  drive_track_create: tracks,
  drive_track_update: tracks,
  drive_track_delete: tracks,
  drive_track_vote: tracks,
  drive_set_destination: handleSetDestination,
  drive_location_update: handleLocationUpdate
};
