import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampPreferredVideoLayers,
  computeRequiredSpatialLayers,
  getProducerSimulcastInfo,
  sanitizeSimulcastVideoInfo
} from '../src/videoLayers';

test('sanitizeSimulcastVideoInfo bounds client-supplied layer metadata', () => {
  const result = sanitizeSimulcastVideoInfo({
    spatialLayers: 99,
    temporalLayers: 99,
    layers: [
      { rid: 'r0', width: 480, height: 270, frameRate: 30, scaleResolutionDownBy: 4, maxBitrate: 300_000, maxFramerate: 30, targetBitrate: 180_000 },
      { rid: 'r1', width: 960, height: 540, frameRate: 30, scaleResolutionDownBy: 2, maxBitrate: 2_500_000, maxFramerate: 30, targetBitrate: 1_400_000 },
      { rid: 'r2', width: 1920, height: 1080, frameRate: 30, scaleResolutionDownBy: 1, maxBitrate: 20_000_000, maxFramerate: 30, targetBitrate: 5_600_000 }
    ]
  });
  assert.ok(result);
  assert.equal(result?.spatialLayers, 3);
  assert.equal(result?.temporalLayers, 4);
  assert.equal(result?.layers.length, 3);
  assert.equal(result?.layers[0].width, 480);
  assert.equal(result?.layers[2].maxBitrate, 20_000_000);
  assert.equal(sanitizeSimulcastVideoInfo({ layers: [] }), null);
  assert.equal(sanitizeSimulcastVideoInfo('not-an-object'), null);
});

test('getProducerSimulcastInfo prefers authoritative producer encodings over stale/hostile metadata', () => {
  const producer = {
    type: 'simulcast',
    rtpParameters: {
      encodings: [
        { rid: 'r0', maxBitrate: 300_000, maxFramerate: 30, scaleResolutionDownBy: 4, scalabilityMode: 'L1T3' },
        { rid: 'r1', maxBitrate: 2_500_000, maxFramerate: 30, scaleResolutionDownBy: 2, scalabilityMode: 'L1T3' },
        { rid: 'r2', maxBitrate: 20_000_000, maxFramerate: 30, scaleResolutionDownBy: 1, scalabilityMode: 'L1T3' }
      ]
    },
    appData: {
      simulcast: {
        spatialLayers: 1,
        temporalLayers: 2,
        layers: [
          { rid: 'r0', width: 480, height: 270, frameRate: 30, scaleResolutionDownBy: 4, maxBitrate: 300_000, maxFramerate: 30, targetBitrate: 180_000 },
          { rid: 'r1', width: 960, height: 540, frameRate: 30, scaleResolutionDownBy: 2, maxBitrate: 2_500_000, maxFramerate: 30, targetBitrate: 1_400_000 },
          { rid: 'r2', width: 1920, height: 1080, frameRate: 30, scaleResolutionDownBy: 1, maxBitrate: 20_000_000, maxFramerate: 30, targetBitrate: 5_600_000 }
        ]
      }
    }
  };
  const info = getProducerSimulcastInfo(producer);
  assert.equal(info?.spatialLayers, 3);
  assert.equal(info?.temporalLayers, 3); // authoritative L1T3 beats stale metadata temporalLayers=2
  assert.equal(info?.layers[2].width, 1920);

  const fallbackInfo = getProducerSimulcastInfo({
    ...producer,
    rtpParameters: {
      encodings: producer.rtpParameters.encodings.map(({ scalabilityMode: _scalabilityMode, ...encoding }) => encoding)
    }
  });
  assert.equal(fallbackInfo?.temporalLayers, 2);
});

test('getProducerSimulcastInfo synthesizes fallback metadata for simulcast producers without hints', () => {
  const info = getProducerSimulcastInfo({
    type: 'simulcast',
    rtpParameters: {
      encodings: [
        { rid: 'r0', maxBitrate: 200_000, maxFramerate: 15, scaleResolutionDownBy: 4, scalabilityMode: 'L1T2' },
        { rid: 'r1', maxBitrate: 1_000_000, maxFramerate: 30, scaleResolutionDownBy: 2, scalabilityMode: 'L1T2' },
        { rid: 'r2', maxBitrate: 4_000_000, maxFramerate: 30, scaleResolutionDownBy: 1, scalabilityMode: 'L1T2' }
      ]
    },
    appData: {}
  });
  assert.equal(info?.spatialLayers, 3);
  assert.equal(info?.temporalLayers, 2);
  assert.equal(info?.layers[0].targetBitrate, 200_000);
  assert.equal(info?.layers[2].maxBitrate, 4_000_000);

  const simple = getProducerSimulcastInfo({
    type: 'simple',
    rtpParameters: { encodings: [{ maxBitrate: 650_000 }] },
    appData: { simulcast: { layers: [{ width: 1920, height: 1080 }] } }
  });
  assert.deepEqual(simple, { spatialLayers: 1, temporalLayers: 1, layers: [] });
});

test('computeRequiredSpatialLayers unions active consumers and ignores paused/closed consumers', () => {
  const consumers = [
    { producerId: 'p1', kind: 'video', type: 'simulcast', closed: false, paused: false, preferredLayers: { spatialLayer: 2 } },
    { producerId: 'p1', kind: 'video', type: 'simulcast', closed: false, paused: false, preferredLayers: { spatialLayer: 0 } },
    { producerId: 'p1', kind: 'video', type: 'simulcast', closed: false, paused: false, preferredLayers: { spatialLayer: 0 } },
    { producerId: 'p1', kind: 'video', type: 'simulcast', closed: false, paused: true, preferredLayers: { spatialLayer: 1 } },
    { producerId: 'p1', kind: 'video', type: 'simulcast', closed: true, paused: false, preferredLayers: { spatialLayer: 1 } },
    { producerId: 'p2', kind: 'video', type: 'simulcast', closed: false, paused: false, preferredLayers: { spatialLayer: 2 } },
    { producerId: 'p1', kind: 'audio', type: 'simple', closed: false, paused: false, preferredLayers: null }
  ];
  assert.deepEqual(computeRequiredSpatialLayers('p1', 2, consumers), [0, 2]);
  assert.deepEqual(computeRequiredSpatialLayers('p1', 2, []), []);
  assert.deepEqual(computeRequiredSpatialLayers('p1', 2, [
    { producerId: 'p1', kind: 'video', type: 'simulcast', closed: false, paused: false, preferredLayers: { spatialLayer: 99 } }
  ]), [2]);
  assert.deepEqual(computeRequiredSpatialLayers('p1', 2, [
    { producerId: 'p1', kind: 'video', type: 'simulcast', closed: false, paused: false, preferredLayers: null }
  ]), [2]);
});

test('clampPreferredVideoLayers keeps layer indexes within the producer capabilities', () => {
  const info = { spatialLayers: 3, temporalLayers: 3, layers: [] };
  assert.deepEqual(clampPreferredVideoLayers(info, 2, 2), { spatialLayer: 2, temporalLayer: 2 });
  assert.deepEqual(clampPreferredVideoLayers(info, 99, 99), { spatialLayer: 2, temporalLayer: 2 });
  assert.deepEqual(clampPreferredVideoLayers(info, -5, 1), { spatialLayer: 0, temporalLayer: 1 });
  assert.deepEqual(clampPreferredVideoLayers(info, 1, undefined), { spatialLayer: 1, temporalLayer: 2 });
  assert.deepEqual(clampPreferredVideoLayers(null, 0, 0), { spatialLayer: 0, temporalLayer: 0 });
});
