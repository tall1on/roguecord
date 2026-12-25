import type { Producer } from 'mediasoup/types';
import type { HandlerMap } from '../registry';
import { createWebRtcTransport, type Peer, type Room, rooms } from '../../mediasoup';
import { getClientIceConfig } from '../../turn';
import { commonVideoCodecs, parseRtpCapabilities } from '../../videoCodecs';
import { sanitizeSimulcastVideoInfo } from '../../videoLayers';
import { ClientConnection, connectionManager } from '../connectionManager';
import { trackRecordings } from '../driveTrackRecordingsRuntime';
import { driveTracksStore } from '../driveTracks';
import { broadcastToChannel, canInChannel } from '../shared/channelAccess';
import { isRoomPeerOwned, mediaPermission, type MediaSource, normalizeMediaSource } from '../shared/voiceRooms';
import { updateMicrophone } from '../shared/voiceState';
import { reconcileProducerActiveLayers } from './voiceConsumers';
import { refreshWhispers } from './voiceWhisper';

const handleCreateWebRtcTransport = async (client: ClientConnection, payload: { channel_id: string, direction: 'send' | 'recv', rtpCapabilities?: unknown }) => {
  if (!client.userId) return;
  const { channel_id, direction } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][transport] create_webrtc_transport ignored: room not found', {
      userId: client.userId,
      channel_id,
      direction,
    });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][transport] create_webrtc_transport ignored: peer not owned', {
      userId: client.userId,
      channel_id,
      direction,
    });
    return;
  }
  if (direction === 'recv') peer.rtpCapabilities = parseRtpCapabilities(payload.rtpCapabilities);
  const iceConfig = getClientIceConfig();
  let transport;
  try {
    transport = await createWebRtcTransport(room.router, {
      channel_id,
      userId: client.userId,
      direction,
    });
  } catch (error) {
    console.error('[WebRTC][server][transport] createWebRtcTransport failed', {
      userId: client.userId,
      channel_id,
      direction,
      error,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: { channel_id, stage: 'create_transport', message: (error as Error).message }
    }));
    return;
  }
  if (!isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][transport] closing transport after peer admission changed', {
      userId: client.userId,
      channel_id,
      direction,
      transportId: transport.id,
    });
    try {
      if (typeof transport.close === 'function') transport.close();
    } catch (error) {
      console.warn('[WebRTC][server][transport] Failed to close stale transport', { channel_id, transportId: transport.id, error });
    }
    return;
  }
  
  peer.transports.set(transport.id, transport);
  peer.transportDirections.set(transport.id, direction);
  transport.observer?.on('close', () => {
    peer.transports.delete(transport.id);
    peer.transportDirections.delete(transport.id);
    if (direction === 'recv') {
      for (const owner of room.peers.values()) {
        for (const [source, offer] of owner.offers ?? []) {
          if (offer.viewers.get(peer) === transport.id) setViewer(room, owner, source, peer, false);
        }
      }
    } else {
      for (const [source, offer] of peer.offers ?? []) {
        if (offer.transportId !== transport.id) continue;
        peer.offers?.delete(source);
        for (const viewer of room.peers.values()) {
          if (viewer !== peer) sendOffer(room, peer, viewer, source, offer.id, false);
        }
      }
    }
  });

  client.ws.send(JSON.stringify({
    type: 'webrtc_transport_created',
    payload: {
      channel_id,
      direction,
      transportOptions: {
        id: transport.id,
        iceParameters: transport.iceParameters,
        iceCandidates: transport.iceCandidates,
        dtlsParameters: transport.dtlsParameters,
      },
      ...iceConfig
    }
  }));
  if (direction === 'recv') void refreshWhispers();
};

const handleConnectWebRtcTransport = async (client: ClientConnection, payload: { channel_id: string, transport_id: string, dtlsParameters: any }) => {
  if (!client.userId) return;
  const { channel_id, transport_id, dtlsParameters } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][transport] connect ignored: room not found', {
      userId: client.userId,
      channel_id,
      transport_id,
    });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const transport = peer.transports.get(transport_id);
  if (!transport || typeof transport.connect !== 'function') {
    console.warn('[WebRTC][server][transport] connect ignored: transport not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      peerTransports: Array.from(peer.transports.keys()),
    });
    return;
  }


  try {
    await transport.connect({ dtlsParameters });
  } catch (error) {
    console.error('[WebRTC][server][transport] mediasoup transport.connect failed', {
      userId: client.userId,
      channel_id,
      transport_id,
      iceState: transport.iceState,
      dtlsState: transport.dtlsState,
      selectedTuple: transport.iceSelectedTuple ?? null,
      error,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: { channel_id, transport_id, stage: 'connect_transport', message: (error as Error).message }
    }));
    return;
  }

  if (!isRoomPeerOwned(room, client, peer) || peer.transports.get(transport_id) !== transport) return;
  client.ws.send(JSON.stringify({
    type: 'webrtc_transport_connected',
    payload: { channel_id, transport_id }
  }));
};

const sendOffer = (room: Room, owner: Peer, viewer: Peer, source: string, id: string, available: boolean) => {
  viewer.ownerClient?.ws.send(JSON.stringify({ type: 'media_offer', payload: {
    channel_id: room.id, user_id: owner.id, source, offer_id: id, available
  } }));
};

const canReceive = (room: Room, viewer: Peer, producer: { id: string; kind: string }) => producer.kind !== 'video'
  || !viewer.rtpCapabilities
  || room.router.canConsume({ producerId: producer.id, rtpCapabilities: viewer.rtpCapabilities });

export const setViewer = (room: Room, owner: Peer, source: string, viewer: Peer, enabled: boolean, transportId = '') => {
  const offer = owner.offers?.get(source);
  if (!offer || owner === viewer || offer.viewers.has(viewer) === enabled) return;
  if (enabled) offer.viewers.set(viewer, transportId);
  else offer.viewers.delete(viewer);
  const watched = offer.viewers.size > 0;
  const codecs = watched && (source === 'camera' || source === 'screen')
    ? commonVideoCodecs(room.router.rtpCapabilities?.codecs ?? [], Array.from(offer.viewers.keys(), (peer) => peer.rtpCapabilities))
    : undefined;
  const codecKey = codecs?.map((codec) => codec.preferredPayloadType).join();
  // The owner switches when a viewer cannot receive the current codec, and back once they are gone.
  if (!watched || (enabled && offer.viewers.size === 1) || codecKey !== offer.codecs) {
    owner.ownerClient?.ws.send(JSON.stringify({ type: 'media_demand', payload: {
      channel_id: room.id, source, offer_id: offer.id, enabled: watched, codecs
    } }));
  }
  offer.codecs = codecKey;
  if (!enabled) return;
  for (const producer of owner.producers.values()) {
    if (producer.closed || producer.appData.offerId !== offer.id || producer.appData.source !== source) continue;
    if (!canReceive(room, viewer, producer)) continue;
    viewer.ownerClient?.ws.send(JSON.stringify({ type: 'new_producer', payload: {
      channel_id: room.id, producer_id: producer.id, user_id: owner.id, kind: producer.kind, source, offer_id: offer.id
    } }));
  }
};

const handleMediaInterest = async (client: ClientConnection, type: string, payload: any) => {
  const { channel_id, source, offer_id, transport_id } = payload;
  const room = rooms.get(channel_id);
  const peer = client.userId && room?.peers.get(client.userId);
  if (!room || !peer || !isRoomPeerOwned(room, client, peer)) return;
  if (!['camera', 'screen', 'screen-audio', 'mic'].includes(source)
    || typeof offer_id !== 'string' || !offer_id || offer_id.length > 100
    || (room.type === 'drive' && source.startsWith('screen'))) return;
  if (type === 'media_subscription') {
    const owner = room.peers.get(payload.user_id);
    if (!owner || owner.offers?.get(source)?.id !== offer_id) return;
    if (payload.enabled && peer.transportDirections.get(transport_id) !== 'recv') return;
    setViewer(room, owner, source, peer, payload.enabled === true, transport_id);
    return;
  }
  // Without speaking rights the microphone is still offered, but stays paused.
  if (payload.available === true && source !== 'mic' && !(await canInChannel(peer.id, channel_id, mediaPermission(source)))) {
    return sendProduceError(client, payload, source, 'You cannot share this in this channel');
  }
  if (!isRoomPeerOwned(room, client, peer)) return;
  peer.offers ??= new Map();
  if (payload.available === true) {
    if (peer.transportDirections.get(transport_id) !== 'send' || peer.offers.has(source)) return;
    peer.offers.set(source, { id: offer_id, transportId: transport_id, viewers: new Map() });
  } else {
    if (peer.offers.get(source)?.id !== offer_id) return;
    peer.offers.delete(source);
  }
  for (const viewer of room.peers.values()) {
    if (peer !== viewer) sendOffer(room, peer, viewer, source, offer_id, payload.available === true);
  }
  if (source === 'camera' && room.type === 'drive') {
    const runs = await driveTracksStore.getActiveRuns(channel_id, peer.id).catch(() => []);
    if (isRoomPeerOwned(room, client, peer)) trackRecordings.sync(channel_id, peer.id, runs);
  }
};

const sendProduceError = (client: ClientConnection, payload: { channel_id: string; request_id?: string; kind?: unknown }, source: MediaSource, message: string) => {
  if (client.ws.readyState !== 1) return;
  client.ws.send(JSON.stringify({ type: 'webrtc_error', payload: {
    channel_id: payload.channel_id, stage: 'produce', kind: payload.kind, source, request_id: payload.request_id ?? null, message
  } }));
};

const handleProduce = async (client: ClientConnection, payload: { channel_id: string, transport_id: string, kind: any, rtpParameters: any, source?: MediaSource, simulcast?: unknown, request_id?: string, offer_id?: string }) => {
  if (!client.userId) return;
  const { channel_id, transport_id, kind, rtpParameters, source = 'mic', request_id } = payload;
  const normalizedSource: MediaSource = normalizeMediaSource(source, kind);
  const simulcast = sanitizeSimulcastVideoInfo(payload.simulcast);
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][producer] produce ignored: room not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      kind,
      source,
    });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const transport = peer.transports.get(transport_id);
  if (!transport || typeof transport.produce !== 'function') {
    console.warn('[WebRTC][server][producer] produce ignored: transport not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      kind,
      source,
      peerTransports: Array.from(peer.transports.keys()),
    });
    client.ws.send(JSON.stringify({ type: 'webrtc_error', payload: { channel_id, transport_id, stage: 'produce', kind, source: normalizedSource, request_id, message: 'Transport not found' } }));
    return;
  }


  const offer = peer.offers?.get(normalizedSource);
  if ((offer || payload.offer_id) && (!offer || offer.id !== payload.offer_id || offer.transportId !== transport_id || !offer.viewers.size)) {
    client.ws.send(JSON.stringify({ type: 'webrtc_error', payload: { channel_id, stage: 'produce', request_id, message: 'No active subscription' } }));
    return;
  }
  const mayShare = async () => normalizedSource === 'mic' || canInChannel(peer.id, channel_id, mediaPermission(normalizedSource));
  if (!(await mayShare())) return sendProduceError(client, payload, normalizedSource, 'You cannot share this in this channel');
  if (!isRoomPeerOwned(room, client, peer)) return;
  let producer;
  try {
    producer = await transport.produce({
      kind,
      rtpParameters,
      appData: {
        source: normalizedSource,
        userId: client.userId,
        ...(offer ? { offerId: offer.id } : {}),
        ...(simulcast ? { simulcast } : {})
      }
    });
  } catch (error) {
    console.error('[WebRTC][server][producer] transport.produce failed', {
      userId: client.userId,
      channel_id,
      transport_id,
      kind,
      source: normalizedSource,
      transportIceState: transport.iceState,
      transportDtlsState: transport.dtlsState,
      error,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: { channel_id, transport_id, stage: 'produce', kind, source: normalizedSource, request_id, message: (error as Error).message }
    }));
    return;
  }
  if (!isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][producer] closing producer after peer admission changed', {
      userId: client.userId,
      channel_id,
      producerId: producer.id,
    });
    try {
      if (typeof producer.close === 'function') producer.close();
    } catch (error) {
      console.warn('[WebRTC][server][producer] Failed to close stale producer', { channel_id, producerId: producer.id, error });
    }
    return;
  }
  peer.producers.set(producer.id, producer);
  const cleanupProduced = () => {
    if (peer.producers.get(producer.id) === producer) peer.producers.delete(producer.id);
    try {
      if (typeof producer.close === 'function') producer.close();
    } catch (error) {
      console.warn('[WebRTC][server][producer] Failed to close stale producer', { channel_id, producerId: producer.id, error });
    }
  };

  const producerContext = {
    userId: client.userId,
    channel_id,
    producerId: producer.id,
    kind: producer.kind,
    source: normalizedSource,
    transport_id,
  };
  if (typeof producer.on === 'function') {
    producer.on('score', (scores) => {
    });
    producer.on('videoorientationchange', (orientation) => {
    });
    producer.on('transportclose', () => {
      peer.producers.delete(producer.id);
    });
  }
  if (typeof producer.observer?.on === 'function') {
    producer.observer.on('pause', () => {
    });
    producer.observer.on('resume', () => {
    });
    producer.observer.on('close', () => {
    });
  }

  // Voice mute/deafen flags should only gate microphone producers.
  // Screen-share audio must continue to flow so viewers can hear shared system audio,
  // and screen/camera video must not be paused by voice-state flags.
  if (!(await mayShare())) {
    cleanupProduced();
    return sendProduceError(client, payload, normalizedSource, 'You cannot share this in this channel');
  }
  if (normalizedSource === 'mic' || normalizedSource === 'screen-audio') {
    try {
      await updateMicrophone(room, peer);
    } catch (error) {
      console.error('[WebRTC][server][producer] producer.pause failed', {
        userId: client.userId,
        channel_id,
        producerId: producer.id,
        source: normalizedSource,
        error,
      });
      cleanupProduced();
      if (client.ws.readyState === 1) {
        client.ws.send(JSON.stringify({
          type: 'webrtc_error',
          payload: {
            channel_id,
            stage: 'produce',
            producer_id: producer.id,
            source: normalizedSource,
            kind: producer.kind ?? kind,
            request_id: request_id ?? null,
            message: error instanceof Error ? error.message : 'Failed to pause producer'
          }
        }));
      }
      return;
    }
  }
  if (!isRoomPeerOwned(room, client, peer)) {
    cleanupProduced();
    return;
  }

  if (!offer && normalizedSource === 'camera' && room.type === 'drive') {
    // A camera turned on mid-run should begin recording for the driver's timed run.
    const runs = await driveTracksStore.getActiveRuns(channel_id, client.userId).catch(() => []);
    if (!isRoomPeerOwned(room, client, peer)) {
      cleanupProduced();
      return;
    }
    trackRecordings.sync(channel_id, client.userId, runs);
  }


  if (offer && (peer.offers?.get(normalizedSource) !== offer || !offer.viewers.size)) {
    cleanupProduced();
    client.ws.send(JSON.stringify({ type: 'webrtc_error', payload: { channel_id, stage: 'produce', request_id, message: 'Subscription ended' } }));
    return;
  }
  client.ws.send(JSON.stringify({
    type: 'produced',
    payload: { channel_id, id: producer.id, source: normalizedSource, request_id: request_id || null }
  }));

  // Broadcast new producer to others
  for (const [otherPeerId, otherPeer] of room.peers) {
    if (otherPeerId !== client.userId && (!offer || offer.viewers.has(otherPeer))) {
      if (offer && !canReceive(room, otherPeer, producer)) {
        // The owner has been told to switch codecs and replaces this producer right away.
        console.warn('[WebRTC][server][producer] viewer cannot receive this codec', {
          channel_id, producerId: producer.id, viewerId: otherPeerId, codec: producer.rtpParameters?.codecs?.[0]?.mimeType
        });
        continue;
      }
      connectionManager.sendToUser(otherPeerId, {
        type: 'new_producer',
        payload: {
          channel_id,
          producer_id: producer.id,
          user_id: client.userId,
          kind: producer.kind,
          source: normalizedSource,
          offer_id: offer?.id
        }
      });
    }
  }

  // Initially nobody consumes this video yet; let the producer turn its encodings off until a
  // consumer actually requests a layer.
  reconcileProducerActiveLayers(room, producer);
};

const handleCloseProducer = async (client: ClientConnection, payload: { channel_id: string, producer_id: string }) => {
  if (!client.userId) return;
  const { channel_id, producer_id } = payload;
  if (!channel_id || !producer_id) return;

  const room = rooms.get(channel_id);
  if (!room) return;

  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;

  const producer = peer.producers.get(producer_id);
  if (!producer) return;

  const source = normalizeMediaSource(producer.appData?.source, producer.kind);
  closeProducer(room, peer, producer, source);
  if (!producer.appData?.offerId && source === 'camera') await syncCameraRecording(room, peer);
};

const closeProducer = (room: Room, peer: Peer, producer: Producer, source: MediaSource) => {
  try {
    if (typeof producer.close === 'function') producer.close();
  } catch (error) {
    console.warn('[WebRTC][server][producer] producer.close failed', { channel_id: room.id, producer_id: producer.id, error });
  }
  peer.producers.delete(producer.id);

  void broadcastToChannel(room.id, {
    type: 'producer_closed',
    payload: {
      channel_id: room.id,
      producer_id: producer.id,
      user_id: peer.id,
      kind: producer.kind,
      source
    }
  });
};

/** Turning the camera off ends any in-progress recording for this driver's active run. */
const syncCameraRecording = async (room: Room, peer: Peer) => {
  if (room.type !== 'drive') return;
  const runs = await driveTracksStore.getActiveRuns(room.id, peer.id).catch(() => []);
  if (room.peers.get(peer.id) === peer) trackRecordings.sync(room.id, peer.id, runs);
};

/** Ends a stream for everybody, because its owner may not send it anymore. */
export const withdrawMedia = async (room: Room, peer: Peer, source: MediaSource) => {
  const producers = [...peer.producers.values()].filter((producer) => normalizeMediaSource(producer.appData?.source, producer.kind) === source);
  const offer = peer.offers?.get(source);
  if (!producers.length && !offer) return;
  peer.offers?.delete(source);
  for (const producer of producers) closeProducer(room, peer, producer, source);
  if (offer) {
    for (const viewer of room.peers.values()) if (viewer !== peer) sendOffer(room, peer, viewer, source, offer.id, false);
  }
  if (source === 'camera') await syncCameraRecording(room, peer);
};

const handleUpdateProducerSimulcast = (
  client: ClientConnection,
  payload: { channel_id?: unknown, producer_id?: unknown, simulcast?: unknown }
) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const producer_id = typeof payload?.producer_id === 'string' ? payload.producer_id : '';
  if (!channel_id || !producer_id) return;

  const room = rooms.get(channel_id);
  if (!room) return;
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const producer = peer?.producers.get(producer_id);
  if (!producer || producer.kind !== 'video') return;

  const simulcast = sanitizeSimulcastVideoInfo(payload.simulcast);
  if (!simulcast) return;
  const existingSimulcast = sanitizeSimulcastVideoInfo(
    (producer.appData as Record<string, unknown> | undefined)?.simulcast
  );
  if (existingSimulcast) {
    // Temporal layer count is fixed by the producer's scalabilityMode until renegotiation.
    simulcast.temporalLayers = existingSimulcast.temporalLayers;
  }

  producer.appData = {
    ...(producer.appData as Record<string, unknown> | undefined),
    simulcast
  };

  for (const otherPeerId of room.peers.keys()) {
    if (otherPeerId === client.userId) continue;
    connectionManager.sendToUser(otherPeerId, {
      type: 'producer_simulcast_updated',
      payload: {
        channel_id,
        producer_id,
        simulcast
      }
    });
  }
};

const handleGetProducers = async (client: ClientConnection, payload: { channel_id: string }) => {
  if (!client.userId) return;
  const { channel_id } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][voice] get_producers ignored: room not found', {
      userId: client.userId,
      channel_id,
    });
    return;
  }
  const clientPeer = room.peers.get(client.userId);
  if (!clientPeer || !isRoomPeerOwned(room, client, clientPeer)) return;
  
  let sentCount = 0;
  for (const [peerId, peer] of room.peers) {
    if (peerId !== client.userId) {
      for (const [source, offer] of peer.offers ?? []) sendOffer(room, peer, clientPeer, source, offer.id, true);
      for (const [producerId, producer] of peer.producers) {
        if (producer.appData?.offerId) continue;
        sentCount += 1;
        client.ws.send(JSON.stringify({
          type: 'new_producer',
          payload: {
            channel_id,
            producer_id: producerId,
            user_id: peerId,
            kind: producer.kind,
            source: normalizeMediaSource(producer.appData?.source, producer.kind)
          }
        }));
      }
    }
  }
};

/** Message types this module answers. */
export const voiceProducerHandlers: HandlerMap = {
  media_offer: (client, payload, type) => handleMediaInterest(client, type, payload),
  media_subscription: (client, payload, type) => handleMediaInterest(client, type, payload),
  create_webrtc_transport: handleCreateWebRtcTransport,
  connect_webrtc_transport: handleConnectWebRtcTransport,
  produce: handleProduce,
  close_producer: handleCloseProducer,
  update_producer_simulcast: handleUpdateProducerSimulcast,
  get_producers: handleGetProducers
};
