import assert from 'node:assert/strict'
import test from 'node:test'

let VoiceProcessor
globalThis.sampleRate = 48000
globalThis.AudioWorkletProcessor = class {
  port = { postMessage: value => { this.meter = value } }
}
globalThis.registerProcessor = (_, Processor) => { VoiceProcessor = Processor }
await import('../src/audio/vadSoftGateProcessor.js')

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
  assert.ok(run(0.1, 4).last > 0.095)
  assert.ok(run(0.001, 75).last > 0.00099)
  assert.ok(run(0.001, 400).last < 0.00009)
})

test('activity mode closes completely and reopens for speech', () => {
  const run = render({ activity: true })
  assert.equal(run(0.001, 20).last, 0)
  assert.ok(run(0.1, 20).open)
  assert.equal(run(0.001, 150).last, 0)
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
