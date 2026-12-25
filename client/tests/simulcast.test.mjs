import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let buildSimulcastPlan
let produceVideoWithSimulcast
let applyVideoProducerEncodingPlan
let applyVideoProducerActiveLayers
let getVoiceCameraSimulcastProducerOptions
let getDriveCameraSimulcastProducerOptions
let getScreenResolutionOptionsForSource
let normalizeScreenStreamPreferenceForSource
let AdaptiveVideoQualityController
let ADAPTIVE_VIDEO_TUNING

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom' })
  ;({
    buildSimulcastPlan,
    produceVideoWithSimulcast,
    applyVideoProducerEncodingPlan,
    applyVideoProducerActiveLayers
  } = await server.ssrLoadModule('/src/utils/videoSimulcast.ts'))
  ;({
    getVoiceCameraSimulcastProducerOptions,
    getDriveCameraSimulcastProducerOptions
  } = await server.ssrLoadModule('/src/utils/driveCamera.ts'))
  ;({
    getScreenResolutionOptionsForSource,
    normalizeScreenStreamPreferenceForSource
  } = await server.ssrLoadModule('/src/utils/screenShare.ts'))
  ;({
    AdaptiveVideoQualityController,
    ADAPTIVE_VIDEO_TUNING
  } = await server.ssrLoadModule('/src/utils/adaptiveVideoQuality.ts'))
})

after(async () => server?.close())

test('simulcast plan builds three ordered low/mid/high layers with realistic target bitrates', () => {
  const plan = buildSimulcastPlan({
    source: 'camera',
    width: 1920,
    height: 1080,
    frameRate: 30,
    maxBitrate: 20_000_000
  })

  assert.equal(plan.simulcast.spatialLayers, 3)
  assert.equal(plan.simulcast.temporalLayers, 2)
  assert.deepEqual(plan.encodings.map((encoding) => encoding.rid), ['r0', 'r1', 'r2'])
  assert.deepEqual(plan.encodings.map((encoding) => encoding.scaleResolutionDownBy), [4, 2, 1])
  assert.deepEqual(plan.encodings.map((encoding) => encoding.maxFramerate), [30, 30, 30])
  assert.ok(plan.encodings.every((encoding) => encoding.scalabilityMode === 'L1T2'))
  assert.deepEqual(plan.encodings.map((encoding) => encoding.active), [false, false, true])

  const layers = plan.simulcast.layers
  assert.deepEqual(layers.map((layer) => [layer.width, layer.height]), [[480, 270], [960, 540], [1920, 1080]])
  assert.ok(layers[0].targetBitrate < layers[1].targetBitrate)
  assert.ok(layers[1].targetBitrate < layers[2].targetBitrate)
  assert.equal(layers[2].maxBitrate, 20_000_000)
  assert.ok(layers[0].maxBitrate <= plan.encodings[0].maxBitrate)
})

test('simulcast plan adapts temporal layers and high-fps layer frame rates', () => {
  const plan60 = buildSimulcastPlan({
    source: 'screen',
    width: 3840,
    height: 2160,
    frameRate: 60,
    maxBitrate: 50_000_000
  })
  // The lowest frame rate the SFU can fall back to is 30.
  assert.equal(plan60.simulcast.temporalLayers, 2)
  assert.deepEqual(plan60.encodings.map((encoding) => encoding.maxFramerate), [30, 30, 60])
  assert.deepEqual(plan60.simulcast.layers.map((layer) => [layer.width, layer.height]), [[960, 540], [1920, 1080], [3840, 2160]])

  const plan24 = buildSimulcastPlan({
    source: 'camera',
    width: 1280,
    height: 720,
    frameRate: 24,
    maxBitrate: 8_000_000
  })
  assert.equal(plan24.simulcast.temporalLayers, 2)
  assert.ok(plan24.encodings.every((encoding) => encoding.scalabilityMode === 'L1T2'))

  const plan15 = buildSimulcastPlan({
    source: 'screen',
    width: 1920,
    height: 1080,
    frameRate: 15,
    maxBitrate: 8_000_000
  })
  assert.equal(plan15.simulcast.temporalLayers, 1)
  assert.ok(plan15.encodings.every((encoding) => encoding.scalabilityMode === 'L1T1'))
})

test('camera simulcast options preserve quality caps for voice and drive cameras', () => {
  const voicePlan = getVoiceCameraSimulcastProducerOptions({ fps: 30, resolution: '1080p' })
  assert.equal(voicePlan.encodings.length, 3)
  assert.equal(voicePlan.encodings[2].maxBitrate, 20_000_000)
  assert.equal(voicePlan.encodings[2].scaleResolutionDownBy, 1)
  assert.equal(voicePlan.simulcast.layers[2].width, 1920)
  assert.equal(voicePlan.simulcast.layers[2].height, 1080)

  const voiceSourcePlan = getVoiceCameraSimulcastProducerOptions(
    { fps: 30, resolution: 'source' },
    { width: 1280, height: 720 }
  )
  assert.equal(voiceSourcePlan.encodings[2].maxBitrate, 8_000_000)
  assert.deepEqual(
    voiceSourcePlan.simulcast.layers.map((layer) => [layer.width, layer.height]),
    [[320, 180], [640, 360], [1280, 720]]
  )

  const drivePlan = getDriveCameraSimulcastProducerOptions()
  assert.equal(drivePlan.encodings.length, 3)
  assert.equal(drivePlan.encodings[2].maxBitrate, 650_000)
  assert.ok(drivePlan.encodings.every((encoding) => encoding.maxBitrate <= 650_000))
  assert.equal(drivePlan.codecOptions.videoGoogleStartBitrate, 350)
})

test('produceVideoWithSimulcast sends simulcast metadata and falls back to a single encoding', async () => {
  const plan = buildSimulcastPlan({
    source: 'screen',
    width: 2560,
    height: 1440,
    frameRate: 30,
    maxBitrate: 20_000_000
  })
  const calls = []
  const transport = {
    produce: async (options) => {
      calls.push(options)
      if (calls.length === 1) throw new Error('simulcast not supported')
      return { id: 'producer-1' }
    }
  }
  const track = { kind: 'video' }
  const producer = await produceVideoWithSimulcast(transport, {
    track,
    producerOptions: {
      encodings: plan.encodings,
      simulcast: plan.simulcast,
      codecOptions: plan.codecOptions
    },
    appData: { source: 'screen' }
  })

  assert.equal(producer.id, 'producer-1')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].encodings.length, 3)
  assert.equal(calls[0].appData.source, 'screen')
  assert.equal(calls[0].appData.simulcast.spatialLayers, 3)
  assert.equal(calls[1].encodings.length, 1)
  assert.equal(calls[1].encodings[0].maxBitrate, plan.encodings[2].maxBitrate)
  assert.equal(calls[1].encodings[0].maxFramerate, plan.encodings[2].maxFramerate)
  assert.equal(calls[1].appData.simulcast, undefined)
})

test('applyVideoProducerEncodingPlan updates each simulcast encoding without losing RIDs', async () => {
  const plan = getVoiceCameraSimulcastProducerOptions({ fps: 30, resolution: '1080p' })
  let applied = null
  const sender = {
    getParameters: () => ({
      encodings: [
        { rid: 'r0', ssrc: 1001, scaleResolutionDownBy: 4, active: true, maxBitrate: 1, maxFramerate: 15, scalabilityMode: 'L1T3' },
        { rid: 'r1', ssrc: 1002, scaleResolutionDownBy: 2, active: false, maxBitrate: 2, maxFramerate: 15, scalabilityMode: 'L1T3' },
        { rid: 'r2', ssrc: 1003, scaleResolutionDownBy: 1, active: false, maxBitrate: 3, maxFramerate: 15, scalabilityMode: 'L1T3' }
      ]
    }),
    setParameters: async (parameters) => {
      applied = parameters
    }
  }
  const updated = await applyVideoProducerEncodingPlan({ rtpSender: sender }, plan)
  assert.equal(updated, true)
  assert.deepEqual(applied.encodings.map((encoding) => encoding.rid), ['r0', 'r1', 'r2'])
  assert.deepEqual(applied.encodings.map((encoding) => encoding.ssrc), [1001, 1002, 1003])
  assert.deepEqual(applied.encodings.map((encoding) => encoding.scaleResolutionDownBy), [4, 2, 1])
  assert.deepEqual(applied.encodings.map((encoding) => encoding.maxBitrate), plan.encodings.map((encoding) => encoding.maxBitrate))
  assert.deepEqual(applied.encodings.map((encoding) => encoding.maxFramerate), [30, 30, 30])
  // Existing on-demand active flags must survive quality preset updates.
  assert.deepEqual(applied.encodings.map((encoding) => encoding.active), [true, false, false])

  const fallbackPlan = getVoiceCameraSimulcastProducerOptions({ fps: 60, resolution: '720p' })
  applied = null
  const updatedAgain = await applyVideoProducerEncodingPlan({ rtpSender: sender }, fallbackPlan)
  assert.equal(updatedAgain, true)
  assert.equal(applied.encodings[2].maxFramerate, 60)
  assert.equal(applied.encodings[0].maxFramerate, 30)
  assert.equal(applied.encodings[2].maxBitrate, 8_000_000)
})

test('applyVideoProducerActiveLayers toggles only demanded simulcast layers and leaves single-layer producers active', async () => {
  let applied = null
  let setCalls = 0
  let currentEncodings = [
    { rid: 'r0', active: false, maxBitrate: 200_000 },
    { rid: 'r1', active: false, maxBitrate: 1_000_000 },
    { rid: 'r2', active: true, maxBitrate: 8_000_000 }
  ]
  const sender = {
    getParameters: () => ({ encodings: currentEncodings.map((encoding) => ({ ...encoding })) }),
    setParameters: async (parameters) => {
      setCalls += 1
      applied = parameters
      currentEncodings = parameters.encodings.map((encoding) => ({ ...encoding }))
    }
  }
  const producer = { rtpSender: sender }

  // A receiver downgraded to the low layer: start low, stop mid/high.
  assert.equal(await applyVideoProducerActiveLayers(producer, [0]), true)
  assert.equal(setCalls, 1)
  assert.deepEqual(applied.encodings.map((encoding) => encoding.active), [true, false, false])
  assert.deepEqual(applied.encodings.map((encoding) => encoding.rid), ['r0', 'r1', 'r2'])

  // No change -> no setParameters call.
  assert.equal(await applyVideoProducerActiveLayers(producer, [0]), true)
  assert.equal(setCalls, 1)

  // Multiple consumers need different layers -> union is active.
  assert.equal(await applyVideoProducerActiveLayers(producer, [0, 2]), true)
  assert.equal(setCalls, 2)
  assert.deepEqual(applied.encodings.map((encoding) => encoding.active), [true, false, true])

  // Nobody consumes -> stop everything (metadata still advertises r0/r1/r2).
  assert.equal(await applyVideoProducerActiveLayers(producer, []), true)
  assert.equal(setCalls, 3)
  assert.deepEqual(applied.encodings.map((encoding) => encoding.active), [false, false, false])

  const singleSender = {
    getParameters: () => ({ encodings: [{ active: true, maxBitrate: 650_000 }] }),
    setParameters: async () => assert.fail('single-layer sender must not be modified')
  }
  assert.equal(await applyVideoProducerActiveLayers({ rtpSender: singleSender }, []), true)
})

test('screen resolution menu only offers options below the native share pixels', () => {
  const values = (height) => getScreenResolutionOptionsForSource(height).map((option) => option.value)

  assert.deepEqual(values(2160), ['source', '1440p', '1080p', '720p', '480p'])
  assert.deepEqual(values(4320), ['source', '4k', '1440p', '1080p', '720p', '480p'])
  assert.deepEqual(values(1440), ['source', '1080p', '720p', '480p'])
  assert.deepEqual(values(1200), ['source', '1080p', '720p', '480p'])
  assert.deepEqual(values(1080), ['source', '720p', '480p'])
  assert.deepEqual(values(720), ['source', '480p'])
  assert.deepEqual(values(480), ['source'])

  assert.equal(normalizeScreenStreamPreferenceForSource({ fps: 30, resolution: '4k' }, 2160).resolution, 'source')
  assert.equal(normalizeScreenStreamPreferenceForSource({ fps: 30, resolution: '4k' }, 4320).resolution, '4k')
  assert.equal(normalizeScreenStreamPreferenceForSource({ fps: 30, resolution: '1080p' }, 2160).resolution, '1080p')
  assert.equal(normalizeScreenStreamPreferenceForSource({ fps: 30, resolution: '720p' }, 720).resolution, 'source')
})

const makeSimulcastInfo = () => buildSimulcastPlan({
  source: 'camera',
  width: 1920,
  height: 1080,
  frameRate: 30,
  maxBitrate: 20_000_000
}).simulcast

const makeInput = (now, overrides = {}) => ({
  now,
  capacityBps: 20_000_000,
  receiverEstimatedMaxBitrateBps: null,
  bitrateBps: 2_000_000,
  jitterMs: 5,
  packetsReceived: 0,
  packetsLost: 0,
  framesDecoded: 0,
  framesDropped: 0,
  totalFreezesDurationMs: 0,
  frameWidth: 1920,
  frameHeight: 1080,
  framesPerSecond: 30,
  playbackFramesDelta: 0,
  playbackDroppedDelta: 0,
  hidden: false,
  ...overrides
})

test('screen and camera viewport caps apply before playback and block healthy upgrades until enlarged', () => {
  for (const source of ['screen', 'camera']) {
    const info = buildSimulcastPlan({ source, width: 3840, height: 2160, frameRate: 30, maxBitrate: 20_000_000 }).simulcast
    const controller = new AdaptiveVideoQualityController(source, info)
    const viewport = { width: 320, height: 200 }
    assert.equal(controller.limitToViewport(viewport).spatialLayer, 0)
    for (let tick = 0; tick <= 6; tick++) {
      assert.equal(controller.evaluate(makeInput(tick * 2000, { viewport, packetsReceived: tick * 100 })), null)
    }
    const expanded = controller.evaluate(makeInput(14000, {
      viewport: { width: 3840, height: 2160 }, packetsReceived: 700, capacityBps: 100_000_000
    }))
    assert.equal(expanded.spatialLayer, info.spatialLayers - 1)
    assert.equal(expanded.reason, 'viewport')
    assert.equal(controller.evaluate(makeInput(15000, { viewport })).reason, 'viewport')
  }
})

test('a view never gets fewer pixels than it shows while a larger layer exists', () => {
  const layerFor = (width, height) => {
    const controller = new AdaptiveVideoQualityController('fit', makeSimulcastInfo()) // 480x270, 960x540, 1920x1080
    controller.limitToViewport({ width, height })
    return controller.preferredLayers.spatialLayer
  }
  assert.equal(layerFor(480.4, 270.2), 0)
  assert.equal(layerFor(490, 276), 1)
  assert.equal(layerFor(960, 540), 1)
  assert.equal(layerFor(1000, 563), 2)
  assert.equal(layerFor(3840, 2160), 2)
  // Letterboxed: the picture is only 480 wide or 270 high.
  assert.equal(layerFor(480, 900), 0)
  assert.equal(layerFor(1600, 270), 0)
})

test('idle camera and screen publications announce without producing, restart, and discard late starts', async () => {
  const { createMediaPublication } = await server.ssrLoadModule('/src/utils/mediaPublication.ts')
  for (const source of ['camera', 'screen', 'screen-audio', 'mic']) {
    const messages = []
    const starts = []
    const stops = []
    const publication = createMediaPublication({
      source, channelId: 'room', transport: { id: 'send' }, track: { readyState: 'live' },
      send: (type, payload) => messages.push({ type, ...payload }),
      produce: async track => {
        starts.push(track)
        const id = starts.length
        return { id, close: () => stops.push(id) }
      },
      onStart() {}, onStop() {}, onError: assert.fail
    })
    assert.equal(messages[0].available, true)
    assert.equal(starts.length, 0)
    await Promise.all([publication.setDemand(true), publication.setDemand(true)])
    publication.setDemand(false)
    assert.deepEqual(stops, [1])
    const replacement = { readyState: 'live' }
    await publication.replaceTrack(replacement)
    const pending = publication.setDemand(true)
    publication.setDemand(false)
    await pending
    assert.equal(starts[1], replacement)
    assert.deepEqual(stops, [1, 2])
    assert.equal(publication.live, null)
    await publication.setDemand(true)
    publication.close()
    assert.deepEqual(stops, [1, 2, 3])
    assert.equal(messages.at(-1).available, false)
  }
})

test('a failed publication starts again while it is wanted, and only then', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createMediaPublication } = await server.ssrLoadModule('/src/utils/mediaPublication.ts')
  let attempts = 0
  const errors = []
  const started = []
  const publication = createMediaPublication({
    source: 'mic', channelId: 'room', transport: { id: 'send' }, track: { readyState: 'live' }, send() {}, onStop() {},
    produce: async () => { if (++attempts < 3) throw new Error('timeout'); return { id: attempts, close() {} } },
    onStart: producer => started.push(producer.id), onError: error => errors.push(error.message)
  })
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
  await publication.setDemand(true)
  assert.equal(attempts, 1)
  t.mock.timers.tick(1000); await settle()
  assert.equal(attempts, 2)
  t.mock.timers.tick(1999); await settle()
  assert.equal(attempts, 2)
  t.mock.timers.tick(1); await settle()
  assert.deepEqual(started, [3])
  assert.equal(errors.length, 2)

  attempts = 0
  publication.setDemand(false)
  await publication.setDemand(true)
  publication.setDemand(false)
  t.mock.timers.tick(60_000); await settle()
  assert.equal(attempts, 1)
  publication.close()
})

test('a still shared screen is not mistaken for a bad connection', () => {
  const still = (tick, overrides) => makeInput(tick * 2000, { screen: true, packetsReceived: tick * 3, playbackFramesDelta: 0, ...overrides })
  const paused = new AdaptiveVideoQualityController('paused', makeSimulcastInfo())
  for (let tick = 0; tick < 5; tick++) assert.equal(paused.evaluate(still(tick)), null)
  // The first change after a pause counts the whole pause as a freeze.
  for (let tick = 5; tick < 10; tick++) assert.equal(paused.evaluate(still(tick, { totalFreezesDurationMs: tick * 6000 })), null)
  assert.equal(paused.preferredLayers.spatialLayer, 2)

  const lossy = new AdaptiveVideoQualityController('lossy', makeSimulcastInfo())
  let lowered = null
  for (let tick = 0; tick < 4 && !lowered; tick++) {
    lowered = lossy.evaluate(still(tick, { packetsReceived: tick * 900, packetsLost: tick * 100, totalFreezesDurationMs: tick * 1500 }))
  }
  assert.equal(lowered?.reason, 'bandwidth')
  let raised = null
  for (let tick = 4; tick < 14 && raised?.reason !== 'upgrade'; tick++) {
    raised = lossy.evaluate(still(tick, { packetsReceived: 2700 + tick, packetsLost: 300, totalFreezesDurationMs: 4500 }))
  }
  assert.equal(raised?.reason, 'upgrade')

  // One stray lost packet does not turn the pause into a network problem.
  const stray = new AdaptiveVideoQualityController('stray', makeSimulcastInfo())
  for (let tick = 0; tick < 8; tick++) {
    assert.equal(stray.evaluate(still(tick, { packetsReceived: tick * 100, packetsLost: tick, totalFreezesDurationMs: tick * 1900 })), null)
  }

  const camera = new AdaptiveVideoQualityController('camera', makeSimulcastInfo())
  camera.evaluate(makeInput(0))
  for (let tick = 1; tick < 3; tick++) camera.evaluate(makeInput(tick * 2000, { packetsReceived: tick * 100, totalFreezesDurationMs: tick * 1300 }))
  assert.ok(camera.preferredLayers.spatialLayer < 2)
})

test('a single hiccup never lowers the quality', () => {
  for (const hiccup of [
    { totalFreezesDurationMs: 1900 }, { packetsLost: 400 }, { playbackDroppedDelta: 50 }, { framesDropped: 60 }, { capacityBps: 200_000 }
  ]) {
    const controller = new AdaptiveVideoQualityController('hiccup', makeSimulcastInfo())
    let after = {}
    for (let tick = 0; tick < 12; tick++) {
      const { capacityBps, playbackDroppedDelta, ...totals } = tick >= 4 ? hiccup : {}
      if (tick >= 4) after = totals
      assert.equal(controller.evaluate(makeInput(tick * 2000, {
        packetsReceived: tick * 1000, framesDecoded: tick * 60, playbackFramesDelta: 60, ...after, ...(tick === 4 ? hiccup : {})
      })), null, JSON.stringify(hiccup))
    }
  }
})

test('a freeze caused by switching layers does not cascade into another downgrade', () => {
  const controller = new AdaptiveVideoQualityController('switching', makeSimulcastInfo())
  controller.setActualLayers({ spatialLayer: 2 })
  const at = (tick, freezes) => controller.evaluate(makeInput(tick * 2000, {
    packetsReceived: tick * 1000, framesDecoded: tick * 60, playbackFramesDelta: 60, totalFreezesDurationMs: freezes
  }))
  for (let tick = 0; tick < 4; tick++) assert.equal(at(tick, 0), null)
  controller.setActualLayers({ spatialLayer: 1 })
  assert.equal(at(4, 1500), null)
  assert.equal(at(5, 3000), null)
  assert.equal(at(6, 3000), null)
  assert.equal(controller.preferredLayers.spatialLayer, 2)
})

test('quality returns in one step after trouble, and retries back off while it persists', () => {
  const info = makeSimulcastInfo()
  const controller = new AdaptiveVideoQualityController('recovery', info)
  let received = 0, lost = 0, now = 0
  const step = lossy => {
    received += lossy ? 700 : 1000
    lost += lossy ? 300 : 0
    return controller.evaluate(makeInput(now += 2000, { packetsReceived: received, packetsLost: lost, playbackFramesDelta: 60 }))
  }
  const until = (lossy, limit = 60) => {
    for (let i = 1; i <= limit; i++) { const decision = step(lossy); if (decision) return { ...decision, samples: i } }
    assert.fail('no decision')
  }
  step(false)
  assert.equal(until(true).spatialLayer, 0)
  const first = until(false)
  assert.equal(first.spatialLayer, 2)
  assert.ok(first.samples <= 4)
  // Fails right away: the next try waits longer and goes up one layer only.
  assert.equal(until(true).spatialLayer, 0)
  const second = until(false)
  assert.equal(second.spatialLayer, 1)
  assert.ok(second.samples > first.samples)
})

test('a view that grows gets its layer back at once, unless the connection cannot carry it', () => {
  const small = { width: 320, height: 180 }, large = { width: 1920, height: 1080 }
  const info = makeSimulcastInfo()
  const weak = { bitrateBps: info.layers[0].targetBitrate / 2, capacityBps: info.layers[0].targetBitrate, frameWidth: info.layers[0].width, frameHeight: info.layers[0].height }
  const controller = new AdaptiveVideoQualityController('grown', info)
  controller.limitToViewport(small)
  assert.equal(controller.preferredLayers.spatialLayer, 0)
  controller.evaluate(makeInput(0, { viewport: small }))
  assert.equal(controller.evaluate(makeInput(2000, { viewport: large, ...weak })), null)
  assert.equal(controller.evaluate(makeInput(4000, { viewport: large, capacityBps: null })).spatialLayer, 2)
})

test('adaptive controller downgrades on sustained packet loss and upgrades after a healthy cooldown', () => {
  const controller = new AdaptiveVideoQualityController('consumer-1', makeSimulcastInfo())
  assert.deepEqual(controller.preferredLayers, { spatialLayer: 2, temporalLayer: 1 })

  assert.equal(controller.evaluate(makeInput(0)), null)

  // 10% loss: first bad sample does not flap immediately.
  assert.equal(controller.evaluate(makeInput(2000, {
    packetsReceived: 900,
    packetsLost: 100,
    framesDecoded: 60,
    playbackFramesDelta: 60
  })), null)

  const downgrade = controller.evaluate(makeInput(4000, {
    packetsReceived: 1800,
    packetsLost: 200,
    framesDecoded: 120,
    playbackFramesDelta: 60
  }))
  assert.ok(downgrade)
  assert.equal(downgrade.spatialLayer, 1)
  assert.equal(downgrade.temporalLayer, 1)
  assert.equal(downgrade.reason, 'bandwidth')

  let upgraded = null
  for (let tick = 1; tick <= 5 && !upgraded; tick += 1) {
    const now = 4000 + tick * 2000
    upgraded = controller.evaluate(makeInput(now, {
      packetsReceived: 1800 + tick * 1000,
      packetsLost: 200,
      framesDecoded: 120 + tick * 60,
      playbackFramesDelta: 60
    }))
  }
  assert.ok(upgraded)
  assert.equal(upgraded.spatialLayer, 2)
  assert.equal(upgraded.temporalLayer, 1)
  assert.equal(upgraded.reason, 'upgrade')
  assert.equal(upgraded.previousSpatial, 1)
})

test('adaptive controller does not upgrade when bandwidth headroom is insufficient', () => {
  const controller = new AdaptiveVideoQualityController('consumer-2', makeSimulcastInfo())
  assert.equal(controller.evaluate(makeInput(0)), null)
  const downgrade = (() => {
    controller.evaluate(makeInput(2000, {
      packetsReceived: 900,
      packetsLost: 100,
      framesDecoded: 60,
      playbackFramesDelta: 60
    }))
    return controller.evaluate(makeInput(4000, {
      packetsReceived: 1800,
      packetsLost: 200,
      framesDecoded: 120,
      playbackFramesDelta: 60
    }))
  })()
  assert.equal(downgrade.spatialLayer, 1)

  for (let tick = 1; tick <= 8; tick += 1) {
    const decision = controller.evaluate(makeInput(4000 + tick * 2000, {
      capacityBps: 5_000_000, // below high layer target * upgrade headroom
      packetsReceived: 1800 + tick * 1000,
      packetsLost: 200,
      framesDecoded: 120 + tick * 60,
      playbackFramesDelta: 60
    }))
    assert.equal(decision, null)
  }
  assert.deepEqual(controller.preferredLayers, { spatialLayer: 1, temporalLayer: 1 })
})

test('adaptive controller reacts to local display drops (CPU pressure) and ignores hidden tabs', () => {
  const run = (id, dropped, samples) => {
    const controller = new AdaptiveVideoQualityController(id, makeSimulcastInfo())
    const decisions = []
    for (let tick = 0; tick <= samples; tick++) {
      const decision = controller.evaluate(makeInput(tick * 2000, {
        packetsReceived: tick * 1000, framesDecoded: tick * 60, playbackFramesDelta: tick ? 60 : 0,
        playbackDroppedDelta: tick ? dropped(controller.preferredLayers.spatialLayer) : 0
      }))
      if (decision) decisions.push(decision)
    }
    return decisions
  }
  const [moderate] = run('consumer-3', () => 12, 3) // 20%
  assert.equal(moderate.spatialLayer, 1)
  assert.equal(moderate.reason, 'cpu')
  assert.equal(run('consumer-3', () => 12, 2).length, 0)

  const [severe] = run('consumer-4', () => 25, 3) // 42%
  assert.equal(severe.spatialLayer, 0)
  assert.equal(severe.temporalLayer, 1) // pixels go, frame rate stays

  // Fewer pixels helped a little: go on. They did not help at all: the display is the cause.
  assert.deepEqual(run('helps', layer => layer === 2 ? 20 : 11, 12).map(d => d.spatialLayer), [1, 0])
  assert.deepEqual(run('covered window', () => 20, 12).map(d => d.spatialLayer), [1])

  const hidden = new AdaptiveVideoQualityController('consumer-5', makeSimulcastInfo())
  assert.equal(hidden.evaluate(makeInput(0, { hidden: true })), null)
  const hiddenDecision = hidden.evaluate(makeInput(2000, {
    hidden: true,
    packetsReceived: 1000,
    framesDecoded: 60,
    playbackFramesDelta: 60,
    playbackDroppedDelta: 30
  }))
  assert.equal(hiddenDecision, null)
  assert.deepEqual(hidden.preferredLayers, { spatialLayer: 2, temporalLayer: 1 })
})

test('adaptive controller downgrades on severe download bandwidth starvation', () => {
  const controller = new AdaptiveVideoQualityController('consumer-6', makeSimulcastInfo())
  assert.equal(controller.evaluate(makeInput(0, { capacityBps: 300_000, bitrateBps: 1_500_000 })), null)
  const decision = controller.evaluate(makeInput(2000, {
    capacityBps: 300_000,
    bitrateBps: 1_500_000,
    packetsReceived: 1000,
    framesDecoded: 60,
    playbackFramesDelta: 60
  }))
  assert.ok(decision)
  assert.equal(decision.reason, 'bandwidth')
  assert.equal(decision.spatialLayer, 0)
  assert.ok(ADAPTIVE_VIDEO_TUNING.severeBandwidthStarvedRatio < ADAPTIVE_VIDEO_TUNING.bandwidthStarvedRatio)
})
