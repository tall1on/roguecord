import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { tuneDeepFilter } from '../src/audio/deepFilterModel.ts'

let VoiceProcessor
let DeepFilterBridge
globalThis.sampleRate = 48000
globalThis.AudioWorkletProcessor = class {
  port = { postMessage: value => { this.meter = value } }
}
globalThis.registerProcessor = (name, Processor) => {
  if (name === 'roguecord-voice') VoiceProcessor = Processor
  else DeepFilterBridge = Processor
}
await import('../src/audio/vadSoftGateProcessor.js')
await import('../src/audio/deepFilterProcessor.js')

function render(options = {}) {
  const processor = new VoiceProcessor({ processorOptions: {
    gate: true, threshold: -45, floor: 0.08, volume: 1, margin: 10, ...options
  } })
  const samples = new Float32Array(128)
  const output = new Float32Array(128)
  return (amplitude, blocks) => {
    samples.fill(amplitude)
    for (let i = 0; i < blocks; i++) processor.process([[samples], [samples]], [[output]])
    return { ...processor.meter, last: output.at(-1) }
  }
}

test('soft gate keeps speech tails and attenuates only after a pause', () => {
  const run = render()
  assert.ok(run(0.1, 7).last > 0.095)
  assert.ok(run(0.001, 75).last > 0.00099)
  assert.ok(run(0.001, 400).last < 0.00009)
})

test('lookahead preserves a quiet onset after silence in both gated modes', () => {
  for (const activity of [false, true]) {
    const run = render({ activity })
    run(0, 400)
    run(0.003, 4)
    // Six blocks of delay at 48 kHz: the third loud block emits the first quiet one.
    const onset = run(0.1, 3).last
    assert.ok(onset > 0.0029 && onset <= 0.00301)
    assert.ok(run(0.1, 4).last > 0.099)
  }
})

test('push to talk and ungated open audio bypass lookahead', () => {
  assert.ok(render({ pushToTalk: true })(0.1, 1).last > 0.07)
  assert.ok(render({ gate: false })(0.1, 1).last > 0.07)
})

test('activity mode fades to silence and reopens for speech', () => {
  const run = render({ activity: true })
  assert.equal(run(0.001, 20).last, 0)
  assert.ok(run(0.1, 20).open)
  const tail = run(0.001, 97).last
  assert.ok(tail > 0 && tail < 0.0009)
  assert.equal(run(0.001, 5).last, 0)
  assert.ok(run(0.1, 7).last > 0.099)
})

test('automatic threshold adapts to a stationary background, not a single loud burst', () => {
  const run = render({ adaptive: true })
  const baseline = run(0.001, 600)
  assert.ok(Math.abs(baseline.threshold + 50) < 1)
  assert.ok(Math.abs(run(0.3, 30).threshold - baseline.threshold) < 1)
  assert.ok(run(0.005, 5000).threshold > -40)
})

test('post-gain meter reflects output and the peak guard bounds hot samples', () => {
  const run = render({ volume: 2 })
  const level = run(0.1, 50)
  assert.ok(Math.abs(level.output - level.input - 6.02) < 0.1)
  assert.ok(Math.abs(run(-0.9, 20).last) <= 0.841)
})

const wasm = readFileSync(new URL('../node_modules/@lofcz/deepfilternet-web/dist/df_bg.wasm', import.meta.url))

test('DeepFilterNet keeps the body of a voice on a slightly noisy microphone', async () => {
  const rate = 48000, size = 480, delay = 1440, length = rate * 4
  let seed = 1
  const random = () => (seed = seed * 16807 % 2147483647) / 1073741823.5 - 1
  // Voiced speech stand-in: a gliding 130 Hz pulse train through three formants, in syllables.
  const clean = new Float32Array(length)
  const formants = [[600, 80], [1300, 100], [2600, 140]].map(([f, bw]) => {
    const r = Math.exp(-Math.PI * bw / rate)
    return { a: 2 * r * Math.cos(2 * Math.PI * f / rate), b: -r * r, g: 1 - r, y1: 0, y2: 0 }
  })
  let phase = 0
  for (let i = 0; i < length; i++) {
    const t = i / rate
    phase += (130 + 25 * Math.sin(2 * Math.PI * 0.7 * t)) / rate
    const pulse = phase >= 1 ? (phase -= 1, 1) : 0
    const envelope = Math.max(0, Math.sin(2 * Math.PI * 2 * t)) ** 0.5
    for (const f of formants) {
      const y = pulse * f.g + f.a * f.y1 + f.b * f.y2
      f.y2 = f.y1; f.y1 = y
      clean[i] += y * envelope
    }
  }
  const power = x => x.reduce((sum, v) => sum + v * v, 0)
  const scale = 0.08 / Math.sqrt(power(clean) / length)
  const noisy = clean.map((v, i) => (clean[i] = v * scale) + random() * 0.08 * 0.08 * Math.sqrt(3))

  const { DeepFilter } = await import('@lofcz/deepfilternet-web')
  const tuned = new Uint8Array(wasm)
  assert.equal(tuneDeepFilter(tuned), 2, 'package changed: check the thresholds in deepFilterModel.ts')
  assert.equal(tuneDeepFilter(tuned), 0)
  const filter = await DeepFilter.create({
    wasmUrl: new Response(tuned, { headers: { 'Content-Type': 'application/wasm' } }), attenuationLimit: 24
  })
  const output = new Float32Array(length)
  filter.process(new Float32Array(size))
  for (let i = 0; i < length; i += size) output.set(filter.process(noisy.slice(i, i + size)), i)
  filter.destroy()
  let error = 0, speech = 0
  for (let i = rate; i < length - delay; i++) { error += (output[i + delay] - clean[i]) ** 2; speech += clean[i] ** 2 }
  const distortion = 10 * Math.log10(error / speech)
  assert.ok(distortion < -20, `distortion ${distortion.toFixed(1)} dB`)
})

test('the denoiser bridge rides out a stalled worker without clicks or lasting delay', () => {
  const size = 480
  const bridge = new DeepFilterBridge({ processorOptions: { size } })
  const waiting = []
  const port = { postMessage: frame => waiting.push(frame.slice()) }
  bridge.port.onmessage({ data: port })
  let phase = 0, last = 0, jump = 0, longest = 0
  const run = (blocks, stalled = false) => {
    for (let b = 0; b < blocks; b++) {
      const input = Float32Array.from({ length: 128 }, () => 0.5 * Math.sin(phase += 2 * Math.PI * 100 / 48000))
      const output = new Float32Array(128)
      assert.equal(bridge.process([[input]], [[output]]), true)
      for (const sample of output) { jump = Math.max(jump, Math.abs(sample - last)); last = sample }
      while (!stalled && waiting.length) port.onmessage({ data: waiting.shift() })
      longest = Math.max(longest, bridge.queue.length)
    }
  }
  run(200)
  assert.equal(bridge.target, 2)
  run(30, true) // 80 ms without the worker
  run(1500)
  assert.ok(jump < 0.03, `jump ${jump}`)
  assert.equal(bridge.target, 3)
  assert.ok(longest > 4)
  assert.ok(bridge.queue.length <= bridge.target + 1) // one more may have arrived mid-frame
})
