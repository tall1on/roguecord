import assert from 'node:assert/strict'
import { randomFillSync } from 'node:crypto'
import test, { before } from 'node:test'
import { loadModules } from './loadModule.mjs'

let files, safety, relays
before(async () => { [files, safety, relays] = await loadModules('/src/utils/inboxFiles.ts', '/src/utils/safetyNumber.ts', '/src/utils/inboxRelays.ts') })
const random = (size) => randomFillSync(new Uint8Array(size))
const PIECE = 256 * 1024

test('files of every size come back as they were, and nothing else does', async () => {
  for (const size of [1, 1000, PIECE - 1, PIECE, PIECE + 1, 3 * PIECE + 77]) {
    const plain = random(size)
    const sealed = await files.encryptFile(new Blob([plain]))
    assert.equal(sealed.data.length, files.encryptedSize(size))
    assert.deepEqual(await files.decryptFile(sealed.data, { ...sealed, size }), plain)
  }
  const plain = random(2 * PIECE)
  const first = await files.encryptFile(new Blob([plain]))
  const second = await files.encryptFile(new Blob([plain]))
  assert.notEqual(first.key, second.key)
  assert.notDeepEqual(first.data.slice(0, 64), second.data.slice(0, 64))

  const { data, key, hash } = first
  const size = plain.length
  const flipped = data.slice()
  flipped[5] ^= 1
  await assert.rejects(files.decryptFile(flipped, { key, hash, size }))
  await assert.rejects(files.decryptFile(data, { key: second.key, hash, size }))
  await assert.rejects(files.decryptFile(data, { key, hash: second.hash, size }))
  await assert.rejects(files.decryptFile(data.slice(0, -1), { key, hash, size }))
})

test('pieces cannot be moved or left out, even with a matching hash', async () => {
  const { createHash } = await import('node:crypto')
  const hashOf = (data) => createHash('sha256').update(data).digest('hex')
  const { data, key } = await files.encryptFile(new Blob([random(3 * PIECE)]))
  const sealed = PIECE + 16
  const swapped = new Uint8Array([...data.subarray(sealed, 2 * sealed), ...data.subarray(0, sealed), ...data.subarray(2 * sealed)])
  await assert.rejects(files.decryptFile(swapped, { key, hash: hashOf(swapped), size: 3 * PIECE }))
  const shorter = data.slice(0, 2 * sealed)
  await assert.rejects(files.decryptFile(shorter, { key, hash: hashOf(shorter), size: 2 * PIECE }))
})

test('only pictures, videos and sounds get a type, whatever the sender says', () => {
  const start = (...parts) => {
    const bytes = new Uint8Array(100)
    let at = 0
    for (const part of parts) for (const byte of typeof part === 'string' ? Buffer.from(part, 'latin1') : part) bytes[at++] = byte
    return files.detectMedia(bytes)
  }
  assert.deepEqual(start([0x89], 'PNG\r\n', [0x1a, 0x0a]), { type: 'image/png', kind: 'image' })
  assert.equal(start([0xff, 0xd8, 0xff, 0xe0]).type, 'image/jpeg')
  assert.equal(start('RIFF', [1, 2, 3, 4], 'WEBP').type, 'image/webp')
  assert.equal(start('RIFF', [1, 2, 3, 4], 'WAVE').kind, 'audio')
  assert.equal(start([0, 0, 0, 24], 'ftypisom').type, 'video/mp4')
  assert.equal(start([0, 0, 0, 24], 'ftypavif').type, 'image/avif')
  assert.equal(start([0, 0, 0, 24], 'ftypheic').kind, null)
  assert.equal(start([0x1a, 0x45, 0xdf, 0xa3]).kind, 'video')
  assert.equal(start('ID3').type, 'audio/mpeg')
  for (const page of ['<!DOCTYPE html><script>', '<svg xmlns="', '%PDF-1.7', 'MZ\x90', '<?xml version', 'plain text', '']) {
    assert.deepEqual(start(page), { type: 'application/octet-stream', kind: null }, page)
  }
})

test('both people see the same safety number, and nobody else', async () => {
  const [a, b, c] = ['a', 'b', 'c'].map((char) => char.repeat(64))
  const number = await safety.safetyNumber(a, b)
  assert.equal(number.length, 12)
  assert.ok(number.every((group) => /^\d{5}$/.test(group)))
  assert.deepEqual(await safety.safetyNumber(b, a), number)
  assert.notDeepEqual(await safety.safetyNumber(a, c), number)
})

test('a file needs a way to everybody', () => {
  const relay = (server, members, maxFileSize, fileDays = 30) => ({ server, host: server, members, maxFileSize, fileDays, calls: maxFileSize > 0 })
  const list = [relay('one', ['a', 'b'], 100), relay('two', ['c'], 50, 7), relay('off', ['a', 'b', 'c', 'd'], 0)]
  assert.deepEqual(relays.fileLimits(list, ['a']), { size: 100, days: 30 })
  assert.deepEqual(relays.fileLimits(list, ['a', 'c']), { size: 50, days: 7 })
  assert.equal(relays.fileLimits(list, ['a', 'd']), null)
  assert.equal(relays.fileLimits([], ['a']), null)
  assert.deepEqual(relays.callRelays(list, 'a').map(({ server }) => server), ['one'])
})
