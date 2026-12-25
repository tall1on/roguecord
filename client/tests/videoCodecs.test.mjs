import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let codecs
let createMediaPublication
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom' })
  codecs = await server.ssrLoadModule('/src/utils/videoCodecs.ts')
  ;({ createMediaPublication } = await server.ssrLoadModule('/src/utils/mediaPublication.ts'))
})
after(() => server.close())

const codec = (name, preferredPayloadType, parameters = {}) => ({ kind: 'video', mimeType: `video/${name}`, clockRate: 90000, preferredPayloadType, parameters, rtcpFeedback: [] })
const AV1 = codec('AV1', 126)
const H264 = codec('H264', 124, { 'packetization-mode': 1, 'profile-level-id': '42e01f', 'level-asymmetry-allowed': 1 })
const HIGH = codec('H264', 120, { 'packetization-mode': 1, 'profile-level-id': '640032', 'level-asymmetry-allowed': 1 })
const VP8 = codec('VP8', 118)

test('iOS never asks for AV1', () => {
  const caps = { codecs: [AV1, codec('rtx', 101, { apt: 126 }), H264, codec('rtx', 102, { apt: 124 })], headerExtensions: [] }
  assert.equal(codecs.receivableRtpCapabilities(caps, false), caps)
  assert.deepEqual(codecs.receivableRtpCapabilities(caps, true).codecs.map(c => c.preferredPayloadType), [124, 102])
})

test('the sender picks the best codec it shares with every viewer', () => {
  const { pickVideoCodec, rateVideoCodec } = codecs
  assert.equal(pickVideoCodec([AV1, H264, VP8], undefined), undefined)
  assert.equal(pickVideoCodec([AV1, H264, VP8], [AV1, H264, VP8]), AV1)
  assert.equal(pickVideoCodec([AV1, HIGH, VP8], [H264, VP8]), VP8)
  assert.equal(rateVideoCodec([AV1], [AV1, H264], [H264, VP8]), 'unusable')
  assert.equal(rateVideoCodec([H264], [AV1, H264], [AV1, H264]), 'usable')
  assert.equal(rateVideoCodec([AV1], [AV1, H264], [AV1, H264]), 'best')
  // No restriction, or nothing to switch to: keep what is running.
  assert.equal(rateVideoCodec([AV1], [AV1], undefined), 'best')
  assert.equal(rateVideoCodec([AV1], [AV1], [H264]), 'best')
})

test('a share switches codec for a new viewer, also while it is still starting, and back later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
  const sendable = [AV1, H264]
  const log = []
  const publication = createMediaPublication({
    source: 'screen', channelId: 'room', transport: { id: 'send' }, track: { readyState: 'live' }, send() {}, onError: assert.fail,
    produce: async (_track, _offerId, _isWanted, accepted) => {
      const picked = codecs.pickVideoCodec(sendable, accepted) ?? sendable[0]
      return { id: picked.mimeType, rtpParameters: { codecs: [picked] }, close() {} }
    },
    rateCodec: (live, accepted) => codecs.rateVideoCodec(live.rtpParameters.codecs, sendable, accepted),
    onStart: live => log.push(`start ${live.id}`), onStop: id => log.push(`stop ${id}`)
  })
  await publication.setDemand(true, [AV1, H264])
  await publication.setDemand(true, [H264])
  // A phone switching apps for a moment does not restart the share.
  await publication.setDemand(true, [AV1, H264])
  t.mock.timers.tick(9_999); await settle()
  await publication.setDemand(true, [H264])
  t.mock.timers.tick(60_000); await settle()
  assert.deepEqual(log, ['start video/AV1', 'stop video/AV1', 'start video/H264'])
  // Once it is gone for good the best codec returns, a single time.
  await publication.setDemand(true, [AV1, H264])
  t.mock.timers.tick(10_000); await settle()
  t.mock.timers.tick(60_000); await settle()
  assert.deepEqual(log.slice(3), ['stop video/H264', 'start video/AV1'])

  // Nothing comes back to life after the last viewer left.
  await publication.setDemand(true, [H264])
  await publication.setDemand(true, [AV1, H264])
  publication.setDemand(false)
  t.mock.timers.tick(60_000); await settle()
  assert.equal(publication.live, null)
  log.length = 0
  const starting = publication.setDemand(true, [AV1, H264])
  await publication.setDemand(true, [H264])
  await starting
  assert.deepEqual(log, ['stop video/AV1', 'start video/H264'])
  assert.equal(publication.live.id, 'video/H264')
})
