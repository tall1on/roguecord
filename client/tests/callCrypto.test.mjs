import assert from 'node:assert/strict'
import { randomFillSync } from 'node:crypto'
import test, { before } from 'node:test'
import { loadModules } from './loadModule.mjs'

let calls
let secrets
before(async () => {
  [calls] = await loadModules('/src/utils/callCrypto.ts')
  secrets = { room: 'r'.repeat(64), caller: 'a'.repeat(64), callee: 'b'.repeat(64), letter: 'letter-1', callerSecret: calls.createCallSecret(), calleeSecret: calls.createCallSecret() }
})
const random = (size) => randomFillSync(new Uint8Array(size))
/** A frame whose first bit says whether it is a whole picture, like VP8 does. */
const picture = (size, isKey) => { const frame = random(size); frame[0] = isKey ? frame[0] & 0xfe : frame[0] | 1; return frame }
const pair = async (source = 'microphone', { from = secrets.caller, change = {}, first = 0 } = {}) => {
  const [mine, theirs] = await Promise.all([calls.createCallKeys(secrets), calls.createCallKeys({ ...secrets, ...change })])
  return [calls.createSealer(await mine(from, source, 'encrypt'), source, first), calls.createOpener(await theirs(from, source, 'decrypt'), source)]
}

test('both sides understand each other, for sound and pictures', async () => {
  for (const source of calls.CALL_SOURCES) {
    const [seal, open] = await pair(source)
    const isPicture = source === 'camera' || source === 'screen'
    for (const size of isPicture ? [10, 11, 5000, 200_000] : [0, 1, 3, 61, 62, 63, 160, 1200]) for (const isKey of [true, false]) {
      const frame = isPicture ? picture(size, isKey) : random(size)
      const sealed = new Uint8Array(await seal(frame.slice()))
      const clear = isPicture ? (isKey ? 10 : 3) : 0
      assert.deepEqual(sealed.slice(0, clear), frame.slice(0, clear))
      if (size > 60) assert.equal(Buffer.from(sealed).indexOf(Buffer.from(frame.slice(clear, clear + 40))), -1)
      assert.deepEqual(new Uint8Array(await open(sealed)), frame)
    }
  }
})

test('the size of sounds does not tell what is said', async () => {
  const [seal] = await pair()
  const sizes = await Promise.all([20, 35, 50, 62].map(async (size) => (await seal(random(size))).byteLength))
  assert.equal(new Set(sizes).size, 1)
})

test('changed, repeated, old and foreign frames are refused', async () => {
  const [seal, open] = await pair('camera')
  const frames = []
  for (let i = 0; i < 1100; i++) frames.push(new Uint8Array(await seal(picture(40, i % 2 === 0))))
  await open(frames[5])
  await open(frames[2])
  await assert.rejects(open(frames[5]))
  await assert.rejects(open(frames[2]))
  for (const at of [1, 12, 30, frames[7].length - 1]) {
    const changed = frames[7].slice()
    changed[at] ^= 2
    await assert.rejects(open(changed), `byte ${at}`)
  }
  await open(frames[7])
  await open(frames[1099])
  await assert.rejects(open(frames[3]))
  await open(frames[1098])
  for (const size of [0, 5, 22]) await assert.rejects(open(new Uint8Array(size)))
})

test('every call, side and source has its own key', async () => {
  const frame = random(100)
  const [seal] = await pair()
  const sealed = await seal(frame)
  for (const change of [{ room: 'x' }, { letter: 'x' }, { callee: 'c'.repeat(64) }, { callerSecret: calls.createCallSecret() }, { calleeSecret: calls.createCallSecret() }]) {
    const [, open] = await pair('microphone', { change })
    await assert.rejects(open(sealed), Object.keys(change)[0])
  }
  // The server cannot send somebody their own voice, or the sound of a screen as a voice.
  await assert.rejects((await pair('microphone', { from: secrets.callee }))[1](sealed))
  await assert.rejects((await pair('sound'))[1](sealed))
  await assert.rejects(calls.createCallKeys({ ...secrets, calleeSecret: 'AAAA' }))
  await assert.rejects(calls.createCallKeys({ ...secrets, callee: secrets.caller }))
})

test('a counter never starts again', async () => {
  const [seal, open] = await pair('microphone', { first: 0xffffffff })
  await open(await seal(random(50)))
  await assert.rejects(seal(random(50)), /used up/)
})
