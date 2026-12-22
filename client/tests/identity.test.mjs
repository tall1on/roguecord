import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { beforeEach, test } from 'node:test'
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'
import { useIdentityVault } from '../src/utils/identityVault.ts'
import { forgetServerAddress, rememberServer, unexpectedAddress } from '../src/utils/knownServers.ts'

const challenge = 'ab'.repeat(32)
const storage = new Map()
beforeEach(() => {
  storage.clear()
  globalThis.window = {}
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  } })
})

function legacyIdentity() {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return {
    version: 1, algorithm: 'ECDSA-P256-SHA256',
    publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }).trim(),
    privateKeyJwk: JSON.stringify(keys.privateKey.export({ format: 'jwk' }))
  }
}

function verifyPQ(publicKey, message, signature) {
  assert.match(publicKey, /^ml-dsa-87:/)
  assert.ok(ml_dsa87.verify(Buffer.from(signature, 'hex'), Buffer.from(message), Buffer.from(publicKey.split(':')[1], 'base64')))
}

test('new identities persist; rotations and imports are all-or-nothing', async () => {
  const vault = useIdentityVault()
  const auth = await vault.prepareAuthentication()
  verifyPQ(auth.publicKey, challenge, (await auth.respond({ challenge })).signature)
  const second = useIdentityVault()
  assert.equal((await second.prepareAuthentication()).publicKey, auth.publicKey)
  const backup = vault.getStoredIdentityExport()
  backup.current.publicKey += 'x'
  await assert.rejects(vault.importStoredIdentity(JSON.stringify(backup)))
  await vault.rotateIdentity()
  await assert.rejects(second.rotateIdentity(), /another tab/)
  await assert.rejects(auth.respond({ challenge }), /expired/)
  const next = await second.prepareAuthentication()
  assert.notEqual(next.publicKey, auth.publicKey)
  const previousKeyId = next.previousKeyIds[0]
  const proof = await next.respond({ challenge, previousKeyId })
  const msg = JSON.stringify(['roguecord:rotate:v1', challenge, previousKeyId, next.publicKey])
  verifyPQ(auth.publicKey, msg, proof.previousSignature)
  verifyPQ(next.publicKey, msg, proof.signature)
})

test('legacy web storage and v1 backups upgrade; v2 restores skipped rotations', async () => {
  const old = legacyIdentity()
  storage.set('publicKey', old.publicKey)
  storage.set('privateKey', old.privateKeyJwk)
  const vault = useIdentityVault()
  assert.equal((await vault.prepareAuthentication()).publicKey, old.publicKey)
  assert.equal(storage.has('privateKey'), false)
  assert.equal(vault.canUpgradeIdentity.value, true)
  await vault.importStoredIdentity(JSON.stringify(old))
  await vault.rotateIdentity()
  await vault.rotateIdentity()
  assert.equal(vault.canUpgradeIdentity.value, false)
  const backup = JSON.stringify(vault.getStoredIdentityExport())
  storage.clear()
  const restored = useIdentityVault()
  await restored.importStoredIdentity(backup)
  const auth = await restored.prepareAuthentication()
  const previousKeyId = createHash('sha256').update(old.publicKey).digest('hex')
  assert.equal(auth.previousKeyIds[1], previousKeyId)
  const msg = JSON.stringify(['roguecord:rotate:v1', challenge, previousKeyId, auth.publicKey])
  const proof = await auth.respond({ challenge, previousKeyId })
  verifyPQ(auth.publicKey, msg, proof.signature)
  assert.ok(verify('sha256', Buffer.from(msg), { key: old.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(proof.previousSignature, 'hex')))
  await assert.rejects(auth.respond({ challenge, previousKeyId: 'unknown' }))
  await assert.rejects(auth.respond({ challenge: msg }))
})

test('desktop migration never falls back to web storage after a failed native write', async () => {
  const old = legacyIdentity()
  storage.set('publicKey', old.publicKey)
  storage.set('privateKey', old.privateKeyJwk)
  let contents = null, writable = false
  window.__TAURI_INTERNALS__ = { invoke: async (name, args) => {
    if (name === 'read_identity_vault') return contents
    assert.equal(name, 'write_identity_vault')
    assert.equal(args.expected, contents)
    if (!writable) throw new Error('read only')
    contents = args.contents
  } }
  await assert.rejects(useIdentityVault().prepareAuthentication(), /read only/)
  assert.equal(storage.get('privateKey'), old.privateKeyJwk)
  writable = true
  const vault = useIdentityVault()
  assert.equal((await vault.prepareAuthentication()).publicKey, old.publicKey)
  assert.equal(storage.size, 0)
  writable = false
  await assert.rejects(vault.rotateIdentity(), /read only/)
  assert.equal((await useIdentityVault().prepareAuthentication()).publicKey, old.publicKey)
})

test('proofs name the server and the address the app connected to', async () => {
  const vault = useIdentityVault()
  const auth = await vault.prepareAuthentication()
  const address = 'wss://Chat.Example:1337'
  const login = await auth.respond({ challenge, serverId: 'server-1' }, address)
  assert.equal(login.host, 'chat.example')
  verifyPQ(auth.publicKey, JSON.stringify(['roguecord:auth:v2', 'chat.example', 'server-1', challenge, auth.publicKey]), login.signature)
  assert.equal((await auth.respond({ challenge }, address)).host, undefined)
  await vault.rotateIdentity()
  const next = await vault.prepareAuthentication()
  const previousKeyId = next.previousKeyIds[0]
  const proof = await next.respond({ challenge, previousKeyId, serverId: 'server-1' }, address)
  const text = JSON.stringify(['roguecord:rotate:v2', 'chat.example', 'server-1', challenge, previousKeyId, next.publicKey])
  verifyPQ(auth.publicKey, text, proof.previousSignature)
  verifyPQ(next.publicKey, text, proof.signature)
})

test('a known server id at an unknown address is reported until it is accepted or forgotten', () => {
  const [real, hostile] = ['wss://chat.example:1337', 'wss://hostile.example']
  assert.equal(unexpectedAddress('server-1', real), null)
  rememberServer('server-1', real)
  rememberServer('server-1', real)
  assert.equal(unexpectedAddress('server-1', real), null)
  assert.deepEqual(unexpectedAddress('server-1', hostile), ['chat.example:1337'])
  assert.equal(unexpectedAddress('constructor', hostile), null)
  rememberServer('server-1', hostile)
  assert.equal(unexpectedAddress('server-1', hostile), null)
  forgetServerAddress(hostile)
  assert.deepEqual(unexpectedAddress('server-1', hostile), ['chat.example:1337'])
  forgetServerAddress(real)
  assert.equal(unexpectedAddress('server-1', hostile), null)
  storage.set('roguecord.known-servers.v1', 'broken')
  assert.equal(unexpectedAddress('server-1', hostile), null)
})
