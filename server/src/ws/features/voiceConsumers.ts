import type { HandlerMap } from '../registry';
import { type Room, rooms } from '../../mediasoup';
import {
  clampPreferredVideoLayers,
  computeRequiredSpatialLayers,
  getProducerSimulcastInfo,
  watchConsumerBandwidth
} from '../../videoLayers';
import { ClientConnection, connectionManager } from '../connectionManager';
import { isRoomPeerOwned, type MediaSource, normalizeMediaSource } from '../shared/voiceRooms';
import { setConsumerActive } from '../shared/voiceState';
import { setViewer } from './voiceProducers';

const handleConsume = async (client: ClientConnection, payload: { channel_id: string, transport_id: string, producer_id: string, rtpCapabilities: any, request_id?: string }) => {
  if (!client.userId) return;
  const { channel_id, transport_id, producer_id, rtpCapabilities, request_id } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][consumer] consume ignored: room not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      producer_id,
    });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const transport = peer.transports.get(transport_id);
  if (!transport || typeof transport.consume !== 'function') {
    console.warn('[WebRTC][server][consumer] consume ignored: transport not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      producer_id,
      peerTransports: Array.from(peer.transports.keys()),
    });
    client.ws.send(JSON.stringify({ type: 'webrtc_error', payload: { channel_id, transport_id, stage: 'consume', producer_id, request_id: request_id || null, message: 'Transport not found' } }));
    return;
  }

  // The router also knows whispers, which are only for those they are meant for.
  const producer = findRoomProducer(room, producer_id);
  const canConsume = !!producer && room.router.canConsume({ producerId: producer_id, rtpCapabilities });
  if (!canConsume) {
    console.error('[WebRTC][server][consumer] Cannot consume', {
      userId: client.userId,
      channel_id,
      transport_id,
      producer_id,
      roomPeers: Array.from(room.peers.keys()),
      transportIceState: transport.iceState,
      transportDtlsState: transport.dtlsState,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: {
        channel_id,
        producer_id,
        stage: 'consume',
        request_id: request_id || null,
        message: 'Cannot consume producer with current RTP capabilities'
      }
    }));
    return;
  }

  let consumer;
  try {
    consumer = await transport.consume({
      producerId: producer_id,
      rtpCapabilities,
      paused: true,
    });
  } catch (error) {
    console.error('[WebRTC][server][consumer] transport.consume failed', {
      userId: client.userId,
      channel_id,
      transport_id,
      producer_id,
      error,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: { channel_id, transport_id, stage: 'consume', producer_id, request_id: request_id || null, message: (error as Error).message }
    }));
    return;
  }
  if (!isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][consumer] closing consumer after peer admission changed', {
      userId: client.userId,
      channel_id,
      consumerId: consumer.id,
    });
    try {
      if (typeof consumer.close === 'function') consumer.close();
    } catch (error) {
      console.warn('[WebRTC][server][consumer] Failed to close stale consumer', { channel_id, consumerId: consumer.id, error });
    }
    return;
  }

  const producerSource = (producer?.appData as { source?: unknown } | undefined)?.source;
  const source: MediaSource = normalizeMediaSource(producerSource, consumer.kind);
  const simulcast = getProducerSimulcastInfo(producer);

  peer.consumers.set(consumer.id, consumer);
  const consumedProducerId = consumer.producerId || producer_id;
  const reconcileConsumedProducer = () => {
    const currentProducer = findRoomProducer(room, consumedProducerId);
    if (currentProducer) reconcileProducerActiveLayers(room, currentProducer);
  };
  const bandwidth = consumer.type === 'simulcast' ? watchConsumerBandwidth(consumer, reconcileConsumedProducer) : null;
  const removeConsumer = () => {
    bandwidth?.stop();
    if (peer.consumers.get(consumer.id) === consumer) peer.consumers.delete(consumer.id);
    reconcileConsumedProducer();
  };

  const consumerContext = {
    userId: client.userId,
    channel_id,
    consumerId: consumer.id,
    producerId: producer_id,
    kind: consumer.kind,
    source,
    transport_id,
  };
  if (typeof consumer.on === 'function') {
    consumer.on('score', (score) => {
    });
    consumer.on('layerschange', (layers) => {
      bandwidth?.layersChanged();
      if (client.ws.readyState !== 1) return;
      client.ws.send(JSON.stringify({
        type: 'consumer_layers_changed',
        payload: {
          channel_id,
          consumer_id: consumer.id,
          layers: layers ?? null
        }
      }));
    });
    consumer.on('producerpause', () => {
    });
    consumer.on('producerresume', () => {
    });
    consumer.on('producerclose', () => {
      removeConsumer();
    });
    consumer.on('transportclose', () => {
      removeConsumer();
    });
  }
  if (typeof consumer.observer?.on === 'function') {
    consumer.observer.on('pause', () => {
    });
    consumer.observer.on('resume', () => {
    });
    consumer.observer.on('close', () => {
      removeConsumer();
    });
  }


  client.ws.send(JSON.stringify({
    type: 'consumed',
    payload: {
      channel_id,
      producer_id,
      id: consumer.id,
      kind: consumer.kind,
      source,
      rtpParameters: consumer.rtpParameters,
      type: consumer.type,
      producerPaused: consumer.producerPaused,
      simulcast,
      preferredLayers: consumer.preferredLayers ?? null,
      currentLayers: consumer.currentLayers ?? null
    }
  }));
};

const handleResumeConsumer = async (client: ClientConnection, payload: { channel_id: string, consumer_id: string }) => {
  if (!client.userId) return;
  const { channel_id, consumer_id } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][consumer] resume ignored: room not found', { userId: client.userId, channel_id, consumer_id });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][consumer] resume ignored: peer not owned', { userId: client.userId, channel_id, consumer_id });
    return;
  }
  const consumer = peer.consumers.get(consumer_id);
  if (!consumer) {
    console.warn('[WebRTC][server][consumer] resume ignored: consumer not found', {
      userId: client.userId,
      channel_id,
      consumer_id,
      peerConsumers: Array.from(peer.consumers.keys()),
    });
    return;
  }
  if (typeof consumer.resume !== 'function') return;

  try {
    await setConsumerActive(peer, consumer, true);
  } catch (error) {
    console.error('[WebRTC][server][consumer] consumer.resume failed', {
      userId: client.userId,
      channel_id,
      consumer_id,
      producer_id: consumer.producerId,
      error,
    });
    return;
  }
  if (!isRoomPeerOwned(room, client, peer) || peer.consumers.get(consumer_id) !== consumer) return;
  const producer = findRoomProducer(room, consumer.producerId);
  if (producer) reconcileProducerActiveLayers(room, producer);
};

const handlePauseConsumer = async (client: ClientConnection, payload: { channel_id: string, consumer_id: string }) => {
  if (!client.userId) return;
  const { channel_id, consumer_id } = payload;

  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][consumer] pause ignored: room not found', { userId: client.userId, channel_id, consumer_id });
    return;
  }

  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][consumer] pause ignored: peer not owned', { userId: client.userId, channel_id, consumer_id });
    return;
  }
  const consumer = peer.consumers.get(consumer_id);
  if (!consumer) {
    console.warn('[WebRTC][server][consumer] pause ignored: consumer not found', {
      userId: client.userId,
      channel_id,
      consumer_id,
      peerConsumers: Array.from(peer.consumers.keys()),
    });
    return;
  }
  if (typeof consumer.pause !== 'function') return;

  try {
    await setConsumerActive(peer, consumer, false);
  } catch (error) {
    console.error('[WebRTC][server][consumer] consumer.pause failed', {
      userId: client.userId,
      channel_id,
      consumer_id,
      producer_id: consumer.producerId,
      error,
    });
    return;
  }
  if (!isRoomPeerOwned(room, client, peer) || peer.consumers.get(consumer_id) !== consumer) return;
  const producer = findRoomProducer(room, consumer.producerId);
  if (producer) reconcileProducerActiveLayers(room, producer);
};

const findRoomProducer = (room: any, producerId: string) => {
  for (const roomPeer of room.peers.values()) {
    const producer = roomPeer.producers.get(producerId);
    if (producer) return producer;
  }
  return undefined;
};

const sameSpatialLayerList = (left: unknown, right: number[]): boolean => (
  Array.isArray(left)
  && left.length === right.length
  && left.every((value, index) => value === right[index])
);

export const reconcileProducerActiveLayers = (room: any, producer: any) => {
  if (!room || !producer || producer.closed) return;
  if (producer.kind !== 'video' || producer.type !== 'simulcast') return;
  const info = getProducerSimulcastInfo(producer);
  if (!info || info.spatialLayers <= 1) return;

  const consumers: any[] = [];
  for (const roomPeer of room.peers.values()) {
    for (const consumer of roomPeer.consumers.values()) {
      consumers.push(consumer);
    }
  }
  const activeSpatialLayers = computeRequiredSpatialLayers(
    producer.id,
    info.spatialLayers - 1,
    consumers
  );
  const producerAppData = (producer.appData ?? {}) as Record<string, unknown>;
  if (sameSpatialLayerList(producerAppData.activeSpatialLayers, activeSpatialLayers)) {
    return;
  }
  producer.appData = {
    ...producerAppData,
    activeSpatialLayers
  };
  const ownerId = typeof producerAppData.userId === 'string' ? producerAppData.userId : null;
  if (!ownerId) return;
  connectionManager.sendToUser(ownerId, {
    type: 'producer_active_layers',
    payload: {
      channel_id: room.id,
      producer_id: producer.id,
      spatial_layers: activeSpatialLayers
    }
  });
};

export const reconcileAllProducerActiveLayers = (room: any) => {
  for (const owner of (room as Room).peers.values()) {
    for (const [source, offer] of owner.offers ?? []) {
      for (const viewer of offer.viewers.keys()) {
        if (room.peers.get(viewer.id) !== viewer) setViewer(room, owner, source, viewer, false);
      }
    }
  }
  for (const roomPeer of room.peers.values()) {
    for (const producer of roomPeer.producers.values()) {
      reconcileProducerActiveLayers(room, producer);
    }
  }
};

const handleCloseConsumer = (
  client: ClientConnection,
  payload: { channel_id?: unknown, consumer_id?: unknown }
) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const consumer_id = typeof payload?.consumer_id === 'string' ? payload.consumer_id : '';
  if (!channel_id || !consumer_id) return;
  const room = rooms.get(channel_id);
  if (!room) return;
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const consumer = peer.consumers.get(consumer_id);
  if (!consumer) return;
  const producerId = consumer.producerId;
  try {
    if (!consumer.closed && typeof consumer.close === 'function') consumer.close();
  } catch (error) {
    console.warn('[WebRTC][server][consumer] consumer.close failed', {
      userId: client.userId,
      channel_id,
      consumer_id,
      producer_id: producerId,
      error,
    });
  }
  peer?.consumers.delete(consumer_id);
  const producer = findRoomProducer(room, producerId);
  if (producer) reconcileProducerActiveLayers(room, producer);
};

const handleSetPreferredLayers = async (
  client: ClientConnection,
  payload: { channel_id?: unknown, consumer_id?: unknown, spatial_layer?: unknown, temporal_layer?: unknown }
) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const consumer_id = typeof payload?.consumer_id === 'string' ? payload.consumer_id : '';
  const spatialLayer = typeof payload?.spatial_layer === 'number' ? payload.spatial_layer : Number(payload?.spatial_layer);
  if (!channel_id || !consumer_id || !Number.isFinite(spatialLayer)) return;

  const room = rooms.get(channel_id);
  if (!room) return;
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const consumer = peer.consumers.get(consumer_id);
  if (!consumer || consumer.kind !== 'video' || consumer.type !== 'simulcast') return;

  const producer = findRoomProducer(room, consumer.producerId);
  const simulcast = getProducerSimulcastInfo(producer);
  const rawTemporalLayer = payload?.temporal_layer;
  const temporalLayer = typeof rawTemporalLayer === 'number' && Number.isFinite(rawTemporalLayer)
    ? rawTemporalLayer
    : undefined;
  const preferredLayers = clampPreferredVideoLayers(simulcast, spatialLayer, temporalLayer);
  if (typeof consumer.setPreferredLayers !== 'function') return;

  try {
    await consumer.setPreferredLayers(preferredLayers);
  } catch (error) {
    console.warn('[WebRTC][server][consumer] setPreferredLayers failed', {
      userId: client.userId,
      channel_id,
      consumer_id,
      producer_id: consumer.producerId,
      preferredLayers,
      error,
    });
    return;
  }
  if (!isRoomPeerOwned(room, client, peer) || peer.consumers.get(consumer_id) !== consumer) return;
  if (producer) reconcileProducerActiveLayers(room, producer);
};

/** Message types this module answers. */
export const voiceConsumerHandlers: HandlerMap = {
  consume: handleConsume,
  close_consumer: handleCloseConsumer,
  pause_consumer: handlePauseConsumer,
  resume_consumer: handleResumeConsumer,
  set_preferred_layers: handleSetPreferredLayers
};
