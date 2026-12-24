import type { HandlerMap } from '../registry';
import type { AccessSnapshot } from '../../access';
import { getOrCreateRoom, getPeer, type Peer, type Room, rooms } from '../../mediasoup';
import { getChannelById, getUserById } from '../../models';
import {
  buildVoiceRoomAnalytics,
  clearVoiceChannelStats,
  removeVoiceClientStats,
  storeVoiceClientStats
} from '../../voiceAnalytics';
import { ClientConnection, connectionManager } from '../connectionManager';
import { driveParticipants } from '../drive';
import { trackRecordings } from '../driveTrackRecordingsRuntime';
import { broadcastActiveRuns, driveTracksStore, endDriveTrackRun } from '../driveTracks';
import { broadcastToChannel, canInChannel, requireChannelPermission } from '../shared/channelAccess';
import { getResolvedUser } from '../shared/members';
import {
  beginPendingRoomJoin,
  cleanupRoomIfEmpty,
  endPendingRoomJoin,
  getPendingRoomJoinCount,
  isRoomPeerOwned,
  mediaPermission,
  normalizeMediaSource
} from '../shared/voiceRooms';
import { reconcileAllProducerActiveLayers } from './voiceConsumers';
import { withdrawMedia } from './voiceProducers';

const handleJoinVoiceChannel = async (
  client: ClientConnection,
  payload: { channel_id: string, isMuted?: boolean, isDeafened?: boolean, takeover?: boolean, session_id?: string }
) => {
  const userId = client.userId;
  if (!userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!channel_id) return;
  if (client.pendingVoiceJoin?.channelId === channel_id) return;
  const pendingJoin = { channelId: channel_id };
  client.pendingVoiceJoin = pendingJoin;
  if (typeof payload.session_id === 'string' && payload.session_id.length <= 64) client.voiceSessionId = payload.session_id;
  const isWanted = () => client.ws.readyState === 1 && client.userId === userId && client.pendingVoiceJoin === pendingJoin;
  const isMuted = payload?.isMuted ?? false;
  const isDeafened = payload?.isDeafened ?? false;
  const takeover = payload?.takeover ?? false;

  try {
    const user = await getUserById(userId);
    if (!user || !isWanted()) return;
    const resolvedJoiner = await getResolvedUser(user.id);
    const avatarUrl = resolvedJoiner?.avatar_url || user.avatar_url;
    const driverAvatarUrl = resolvedJoiner?.driver_avatar_url || user.driver_avatar_url;
    // Validate immediately before admission so deletion or identity changes during lookups cannot create a stale room.
    const channel = await getChannelById(channel_id);
    if (!isWanted()) return;
    if (!channel || (channel.type !== 'voice' && channel.type !== 'drive')) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Voice or drive channel not found' } }));
      return;
    }
    if (!(await requireChannelPermission(client, channel_id, 'connect', 'You cannot join this channel', 'Voice or drive channel not found'))) return;
    if (!isWanted()) return;

    // Keep the room alive while a join is still acquiring it, so a concurrent leave/abort
    // cannot close the router out from under this join.
    beginPendingRoomJoin(channel_id);
    let pendingRoomJoinReserved = true;
    const releasePendingRoomJoin = () => {
      if (!pendingRoomJoinReserved) return;
      pendingRoomJoinReserved = false;
      endPendingRoomJoin(channel_id);
    };

    let room: Room | undefined;
    let driveAdmittedByThisJoin = false;
    let activePeer: Peer | undefined;

    const abortJoin = (peerToRemove?: Peer) => {
      releasePendingRoomJoin();
      if (channel.type === 'drive' && driveAdmittedByThisJoin && driveParticipants.owns(channel_id, client)) {
        driveParticipants.leave(channel_id, client);
      }
      driveAdmittedByThisJoin = false;
      if (room && peerToRemove
        && room.peers.get(userId) === peerToRemove
        && (!peerToRemove.ownerClient || peerToRemove.ownerClient === client)) {
        for (const transport of Array.from(peerToRemove.transports.values())) {
          try {
            if (typeof transport.close === 'function') transport.close();
          } catch (error) {
            console.warn('[WebRTC][server] Failed to close transport during aborted join', { channel_id, userId, error });
          }
        }
        room.peers.delete(userId);
        reconcileAllProducerActiveLayers(room);
        removeVoiceClientStats(channel_id, userId);
        void broadcastToChannel(channel_id, {
          type: 'user_left_voice',
          payload: { channel_id, user_id: userId }
        });
      }
      if (room) cleanupRoomIfEmpty(channel_id, room);
    };

    try {
      room = await getOrCreateRoom(channel_id);
      room.type = channel.type;

      // Re-validate after room acquisition in case the channel was deleted or changed while creating the router.
      const currentChannel = await getChannelById(channel_id);
      const mayConnect = await canInChannel(userId, channel_id, 'connect');
      if (!isWanted()) {
        abortJoin();
        return;
      }
      if (currentChannel && !mayConnect) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You cannot join this channel' } }));
        abortJoin();
        return;
      }
      if (!currentChannel || (currentChannel.type !== 'voice' && currentChannel.type !== 'drive') || currentChannel.type !== channel.type) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Voice or drive channel not found' } }));
        abortJoin();
        return;
      }

      const oldOwner = room.peers.get(userId)?.ownerClient;
      if (oldOwner && oldOwner !== client) {
        const notice = JSON.stringify({ type: 'voice_session_taken_over', payload: { channel_id } });
        // After a network change the old connection can look alive for minutes, but it is the same app.
        const sameApp = !!client.voiceSessionId && oldOwner.voiceSessionId === client.voiceSessionId;
        if (takeover !== true && !sameApp) {
          if (payload.takeover === false) client.ws.send(notice);
          else client.ws.send(JSON.stringify({ type: 'error', payload: {
            message: `${channel.type === 'drive' ? 'Drive' : 'Voice'} channel already joined on another connection`
          } }));
          abortJoin();
          return;
        }

        // The pending join keeps the router alive. Leave and replace the peer without yielding.
        leaveVoiceRoom(oldOwner, { channel_id }, { keepTrackRuns: sameApp });
        try {
          if (oldOwner.ws.readyState === 1) oldOwner.ws.send(notice);
        } catch (error) {
          console.warn('[WebRTC][server] Failed to notify previous voice owner about takeover', { channel_id, userId, error });
        }
      }
      if (channel.type === 'drive') {
        try {
          driveParticipants.admit(channel_id, client);
          driveAdmittedByThisJoin = true;
        } catch (error) {
          if (client.ws.readyState === 1) {
            client.ws.send(JSON.stringify({ type: 'error', payload: { message: (error as Error).message } }));
          }
          abortJoin();
          return;
        }
      }

      const peer = getPeer(room, userId);
      activePeer = peer;
      peer.ownerClient = client;
      peer.isMuted = isMuted;
      peer.isDeafened = isDeafened;

      const isJoinStillCurrent = () => isWanted()
        && isRoomPeerOwned(room as Room, client, peer)
        && room?.peers.get(userId) === peer
        && rooms.get(channel_id) === room
        && (channel.type !== 'drive' || driveParticipants.owns(channel_id, client));

      type VoiceJoinedUser = {
        id: string;
        username: string;
        avatar_url: string | null | undefined;
        driver_avatar_url?: string | null;
        isMuted: boolean | undefined;
        isDeafened: boolean | undefined;
      };
      // Look up each participant once. When nobody is missing, the list is built without yielding, so it is current.
      const profiles = new Map<string, Awaited<ReturnType<typeof getResolvedUser>>>();
      for (;;) {
        const missing = [...room.peers.keys()].filter((id) => !profiles.has(id));
        if (!missing.length || !isJoinStillCurrent()) break;
        for (const id of missing) profiles.set(id, await getResolvedUser(id));
      }
      if (!isJoinStillCurrent()) {
        abortJoin(peer);
        return;
      }
      const users: VoiceJoinedUser[] = [];
      for (const [id, roomPeer] of room.peers) {
        const profile = profiles.get(id);
        if (profile) users.push({
          id,
          username: profile.username,
          avatar_url: profile.avatar_url,
          driver_avatar_url: profile.driver_avatar_url,
          isMuted: roomPeer.isMuted,
          isDeafened: roomPeer.isDeafened
        });
      }

      // Call-start detection (idempotent): callStartedAt is null ONLY when this is the first member of an empty channel.
      // Re-joins by an existing member, or additional members joining an active call, leave it untouched (timer persists).
      let callJustStarted = false;
      if (room.callStartedAt == null) {
        room.callStartedAt = Date.now();
        callJustStarted = true;
      }

          void broadcastToChannel(channel_id, {
        type: 'user_joined_voice',
        payload: {
          channel_id,
          user: { id: user.id, username: user.username, avatar_url: avatarUrl, driver_avatar_url: driverAvatarUrl, isMuted: peer.isMuted, isDeafened: peer.isDeafened }
        }
      });

      if (callJustStarted) {
        void broadcastToChannel(channel_id, {
          type: 'voice_call_started',
          payload: { channel_id, started_at: room.callStartedAt }
        });
      }

      client.ws.send(JSON.stringify({
        type: 'voice_channel_joined',
        payload: {
          channel_id,
          rtpCapabilities: room.router.rtpCapabilities,
          users,
          started_at: room.callStartedAt
        }
      }));
      if (channel.type === 'drive') driveParticipants.snapshot(channel_id, client);
      if (channel.type === 'drive') {
        void broadcastActiveRuns(channel_id).catch(console.error);
        // Rejoining after an outage re-syncs the recording session: an expired run stops it, an active
        // run keeps the session (and its three-minute cap) running.
        void driveTracksStore.getActiveRuns(channel_id, userId)
          .then((runs) => trackRecordings.reconcile(channel_id, userId, runs))
          .catch(console.error);
      }
    } catch (error) {
      if (room) abortJoin(activePeer);
      throw error;
    } finally {
      releasePendingRoomJoin();
      if (room && room.peers.size === 0 && getPendingRoomJoinCount(channel_id) === 0) {
        cleanupRoomIfEmpty(channel_id, room);
      }
    }
  } finally {
    if (client.pendingVoiceJoin === pendingJoin) client.pendingVoiceJoin = null;
  }
};

export const handleLeaveVoiceChannel = async (client: ClientConnection, payload: { channel_id: string }, options?: { keepTrackRuns?: boolean }) => {
  if (client.pendingVoiceJoin?.channelId === payload?.channel_id) client.pendingVoiceJoin = null;
  leaveVoiceRoom(client, payload, options);
};

const leaveVoiceRoom = (client: ClientConnection, payload: { channel_id: string }, options: { keepTrackRuns?: boolean } = {}) => {
  if (!client.userId) return;
  const { channel_id } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    removeVoiceClientStats(channel_id, client.userId);
    clearVoiceChannelStats(channel_id);
    driveParticipants.leave(channel_id, client);
    // Keep the recording session across a dropped connection; stop it on an explicit leave.
    if (!options.keepTrackRuns) {
      trackRecordings.shutdownDriver(channel_id, client.userId);
      void endDriveTrackRun(channel_id, client.userId).catch(console.error);
    }
    return;
  }
  if (room.type === 'drive') {
    if (!driveParticipants.owns(channel_id, client)) return;
    driveParticipants.leave(channel_id, client);
    // A dropped connection keeps runs and recordings alive so short outages do not lose them.
    if (!options.keepTrackRuns) {
      trackRecordings.shutdownDriver(channel_id, client.userId);
      void endDriveTrackRun(channel_id, client.userId).catch(console.error);
    }
  } else {
    const existingPeer = room.peers.get(client.userId);
    if (!existingPeer) return;
    if (existingPeer.ownerClient && existingPeer.ownerClient !== client) return;
  }
  
  const peer = room.peers.get(client.userId);
  if (peer) {
    for (const transport of Array.from(peer.transports.values())) {
      try {
        if (typeof transport.close === 'function') transport.close();
      } catch (error) {
        console.warn('[WebRTC][server] Failed to close transport on leave', { channel_id, userId: client.userId, error });
      }
    }
    room.peers.delete(client.userId);
    reconcileAllProducerActiveLayers(room);
  }
  removeVoiceClientStats(channel_id, client.userId);

  void broadcastToChannel(channel_id, {
    type: 'user_left_voice',
    payload: { channel_id, user_id: client.userId }
  });

  if (room.peers.size === 0 && getPendingRoomJoinCount(channel_id) === 0) {
    cleanupRoomIfEmpty(channel_id, room);
  }
};

const handleVoiceClientStats = (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const room = rooms.get(channel_id);
  const peer = room?.peers.get(client.userId);
  if (!channel_id || !room || !peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][analytics] voice_client_stats ignored', {
      userId: client.userId,
      channel_id,
      hasRoom: Boolean(room),
      isPeer: room?.peers.has(client.userId) ?? false,
    });
    return;
  }

  const stored = storeVoiceClientStats(channel_id, client.userId, payload);
  if (!stored) {
    console.warn('[WebRTC][server][analytics] voice_client_stats invalid payload', {
      userId: client.userId,
      channel_id,
    });
    return;
  }

};

const handleGetVoiceRoomAnalytics = async (client: ClientConnection, payload: { channel_id?: string }) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';

  const room = rooms.get(channel_id);
  const peer = room?.peers.get(client.userId);
  if (!channel_id || !room || !peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][analytics] get_voice_room_analytics rejected', {
      userId: client.userId,
      channel_id,
      hasRoom: Boolean(room),
      isPeer: room?.peers.has(client.userId) ?? false,
    });
    client.ws.send(JSON.stringify({
      type: 'voice_room_analytics',
      payload: {
        channel_id,
        generated_at: Date.now(),
        call_started_at: room?.callStartedAt ?? null,
        error: 'not_in_voice_channel',
        summary: {
          participants: 0,
          clients_reporting: 0,
          relayed_participants: 0,
          direct_participants: 0,
          total_out_bitrate_kbps: 0,
          total_in_bitrate_kbps: 0,
          avg_ping_ms: null,
          server_ice_states: {},
          server_dtls_states: {},
          client_connection_states: {},
          total_producers: 0,
          total_consumers: 0,
          audio_streams: 0,
          video_streams: 0,
        },
        participants: [],
      }
    }));
    return;
  }

  try {
    const analytics = await buildVoiceRoomAnalytics(channel_id, room);
    client.ws.send(JSON.stringify({
      type: 'voice_room_analytics',
      payload: analytics,
    }));
  } catch (error) {
    console.error('[WebRTC][server][analytics] buildVoiceRoomAnalytics failed', {
      userId: client.userId,
      channel_id,
      error,
    });
  }
};

/** Pauses the microphone of somebody who is muted, deafened or may not speak, and resumes it when none of these applies. */
export const updateMicrophone = async (room: Room, peer: Peer) => {
  for (const producer of [...peer.producers.values()]) {
    // Pausing screen/camera producers causes remote video frame freeze/black screen.
    if (normalizeMediaSource(producer.appData?.source, producer.kind) !== 'mic') continue;
    const maySpeak = await canInChannel(peer.id, room.id, 'speak');
    if (peer.isMuted || peer.isDeafened || !maySpeak) {
      if (producer.paused !== true && typeof producer.pause === 'function') await producer.pause();
    } else if (producer.paused !== false && typeof producer.resume === 'function') await producer.resume();
  }
};

/** Ends calls and streams of people who may no longer take part in them. */
export const enforceVoiceAccess = async (access: AccessSnapshot) => {
  for (const [channel_id, room] of [...rooms]) {
    if (!access.channel(channel_id)) continue;
    for (const peer of [...room.peers.values()]) {
      const client = peer.ownerClient;
      if (client && !access.can(peer.id, channel_id, 'connect')) {
        leaveVoiceRoom(client, { channel_id });
        // Clients leave the call on this message. The reason is for those that can show it.
        if (client.ws.readyState === 1) client.ws.send(JSON.stringify({ type: 'voice_session_taken_over', payload: { channel_id, reason: 'no_access' } }));
        continue;
      }
      for (const source of ['camera', 'screen', 'screen-audio'] as const) {
        if (!access.can(peer.id, channel_id, mediaPermission(source))) await withdrawMedia(room, peer, source);
      }
      await updateMicrophone(room, peer);
    }
  }
};

const handleVoiceStateUpdate = async (client: ClientConnection, payload: { channel_id: string, isMuted: boolean, isDeafened: boolean, request_id?: string }) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!channel_id) return;
  const { isMuted, isDeafened } = payload;

  const room = rooms.get(channel_id);
  if (!room) return;

  const peer = room.peers.get(client.userId);
  if (!peer) return;
  if (!isRoomPeerOwned(room, client, peer)) {
    if (client.ws.readyState === 1) {
      client.ws.send(JSON.stringify({
        type: 'error',
        payload: {
          message: room.type === 'drive'
            ? 'Join the drive channel before media signaling'
            : 'Join the voice channel before media signaling',
          request_id: payload?.request_id ?? null
        }
      }));
    }
    return;
  }

  peer.isMuted = isMuted;
  peer.isDeafened = isDeafened;

  await updateMicrophone(room, peer);
  if (!isRoomPeerOwned(room, client, peer)) return;

  void broadcastToChannel(channel_id, {
    type: 'voice_state_updated',
    payload: {
      channel_id,
      user_id: client.userId,
      isMuted,
      isDeafened
    }
  });
};

export const removeUserFromDriveChannels = async (userId: string) => {
  for (const connection of connectionManager.getClients()) {
    if (connection.userId === userId) {
      for (const channel_id of driveParticipants.channelsFor(connection)) await handleLeaveVoiceChannel(connection, { channel_id });
    }
  }
};

/** Message types this module answers. */
export const voiceHandlers: HandlerMap = {
  join_voice_channel: handleJoinVoiceChannel,
  leave_voice_channel: (client, payload) => handleLeaveVoiceChannel(client, payload),
  voice_state_update: handleVoiceStateUpdate,
  voice_client_stats: handleVoiceClientStats,
  get_voice_room_analytics: handleGetVoiceRoomAnalytics
};
