import assert from 'node:assert/strict'
import test from 'node:test'
import { microphoneBitrate, microphoneProducerOptions, setMicrophoneBitrate } from '../src/utils/microphoneBitrate.ts'
import { channelPasswords, duckVolume, joinDetails, prioritySpeakers } from '../src/utils/voiceGate.ts'

test('a priority speaker makes everybody else quieter', () => {
  assert.equal(duckVolume('a', 0.8), 0.8)
  prioritySpeakers.add('b')
  assert.ok(Math.abs(duckVolume('a', 0.8) - 0.16) < 1e-9)
  // Somebody turned up to 200% must not stay loud, because elements stop at 100% anyway.
  assert.ok(Math.abs(duckVolume('a', 2) - 0.2) < 1e-9)
  assert.equal(duckVolume('b', 0.8), 0.8)
  prioritySpeakers.clear()
  assert.equal(duckVolume('a', 2), 2)
})

test('the bitrate of a channel limits the microphone, and older servers have none', () => {
  assert.equal(microphoneBitrate(undefined), 384_000)
  assert.equal(microphoneBitrate({ audio_bitrate: null }), 384_000)
  assert.equal(microphoneBitrate({ audio_bitrate: 8 }), 8_000)
  assert.equal(microphoneBitrate({ audio_bitrate: 9000 }), 384_000)
  assert.deepEqual(microphoneProducerOptions(null, 64_000).encodings, [{ maxBitrate: 64_000 }])
})

test('changing the bitrate ignores closed producers and survives a failure', async () => {
  const calls = []
  const producer = { closed: false, setRtpEncodingParameters: async (value) => { calls.push(value) } }
  await setMicrophoneBitrate(producer, 32_000)
  await setMicrophoneBitrate({ ...producer, closed: true }, 1)
  await setMicrophoneBitrate(undefined, 1)
  const { warn } = console
  console.warn = () => {}
  try {
    await setMicrophoneBitrate({ setRtpEncodingParameters: async () => { throw new Error('no') } }, 1)
  } finally {
    console.warn = warn
  }
  assert.deepEqual(calls, [{ maxBitrate: 32_000 }])
})

test('joining says what the client can do, and only sends a password that was entered', () => {
  assert.equal(JSON.stringify(joinDetails('x')), '{"voice_version":2}')
  channelPasswords.set('x', 'secret')
  assert.deepEqual(joinDetails('x'), { voice_version: 2, password: 'secret' })
  channelPasswords.clear()
})
