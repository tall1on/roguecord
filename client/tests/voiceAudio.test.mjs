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
