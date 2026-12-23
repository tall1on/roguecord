import assert from 'node:assert/strict';
import test from 'node:test';
import type { RtpCapabilities } from 'mediasoup/types';
import { createRouter, createWorker } from '../src/mediasoup';
import { commonVideoCodecs, parseRtpCapabilities } from '../src/videoCodecs';

const without = (caps: RtpCapabilities, ...names: string[]): RtpCapabilities => ({
  ...caps, codecs: caps.codecs?.filter((codec) => !names.includes(codec.mimeType.toLowerCase()))
});

test('a viewer without AV1 moves the shared codec to one everybody can receive', async (t) => {
  const worker = await createWorker();
  t.after(() => worker.close());
  const router = await createRouter();
  const all = parseRtpCapabilities(router.rtpCapabilities)!;
  const codecs = router.rtpCapabilities.codecs!;
  const iphone = without(all, 'video/av1');
  const first = (...viewers: Array<RtpCapabilities | undefined>) => commonVideoCodecs(codecs, viewers)[0].mimeType;

  assert.equal(first(), 'video/AV1');
  assert.equal(first(all, undefined), 'video/AV1');
  assert.equal(first(all, iphone), 'video/H264');
  assert.equal(first(iphone, without(all, 'video/h264')), 'video/VP9');
  // Nobody loses their picture because of a viewer who can receive nothing at all.
  assert.equal(first(all, without(all, 'video/av1', 'video/h264', 'video/vp9', 'video/vp8')), 'video/AV1');
  assert.ok(commonVideoCodecs(codecs, []).every((codec) => codec.kind === 'video' && codec.mimeType !== 'video/rtx'));

  // The worker agrees: this is the refusal that left iPhones with a black tile.
  const transport = await router.createWebRtcTransport({ listenInfos: [{ protocol: 'udp', ip: '127.0.0.1' }] });
  const produce = (index: number, mid: string) => transport.produce({ kind: 'video', rtpParameters: {
    mid, codecs: [{ ...codecs[index], payloadType: 100 + index }] as any, encodings: [{ ssrc: 1000 + index }]
  } });
  const indexOf = (mimeType: string) => codecs.findIndex((codec) => codec.mimeType === mimeType);
  const av1 = await produce(indexOf('video/AV1'), '0');
  const h264 = await produce(indexOf('video/H264'), '1');
  assert.equal(router.canConsume({ producerId: av1.id, rtpCapabilities: iphone }), false);
  assert.equal(router.canConsume({ producerId: h264.id, rtpCapabilities: iphone }), true);
});

test('malformed capabilities count as unknown', () => {
  for (const value of [undefined, null, 'x', { codecs: 'x' }, { codecs: [{ mimeType: 1 }] }]) {
    assert.equal(parseRtpCapabilities(value), undefined);
  }
});
