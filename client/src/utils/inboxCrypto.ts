import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import type { Key } from './identityVault';

const utf8 = new TextEncoder();
function encode(data: Uint8Array) {
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(binary);
}
const decode = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const hash = async (text: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(text))));
export const identityId = (key: Key) => hash(key.publicKey);
const ec = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const aes = (data: Uint8Array) => crypto.subtle.importKey('raw', new Uint8Array(data), 'AES-GCM', false, ['encrypt', 'decrypt']);
export const randomId = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export type Bundle = { id: string; publicKey: string; kem: string; proof: string };

export async function encrypt(key: CryptoKey, label: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(label) }, key, utf8.encode(JSON.stringify(value)));
  return encode(iv) + encode(new Uint8Array(data));
}
export async function decrypt(key: CryptoKey, label: string, value: string) {
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(value.slice(0, 16)), additionalData: utf8.encode(label) }, key, decode(value.slice(16)));
  return JSON.parse(new TextDecoder().decode(data));
}
async function verify(key: string, text: string, signature: Uint8Array) {
  const bytes = utf8.encode(text);
  if (key.startsWith('ml-dsa-87:')) return ml_dsa87.verify(signature, bytes, decode(key.slice(10)));
  const publicKey = await crypto.subtle.importKey('spki', decode(key.replace(/-----[^-]+-----|\s/g, '')), ec, false, ['verify']);
  return crypto.subtle.verify(ec, publicKey, new Uint8Array(signature), bytes);
}
const certificate = (id: string, kem: string) => `roguecord:kem:v1:${id}:${kem}`;
export async function checkBundle(id: string, bundle: Bundle) {
  if (!bundle || bundle.id !== id || await hash(bundle.publicKey) !== id || !/^(?:[a-f0-9]{2})+$/.test(bundle.proof)
    || !await verify(bundle.publicKey, certificate(id, bundle.kem), Uint8Array.from(bundle.proof.match(/../g)!, v => parseInt(v, 16)))) {
    throw new Error('Unverified encryption key');
  }
  return bundle;
}

export type Stock = { device: string; batch: string; signature: string; used: number };
const prekeyProof = (id: string, device: string, batch: string) => `roguecord:olm:v2:${id}:${device}:${batch}`;

export async function verifyPrekey(peer: Bundle, device: string, stock: Stock) {
  if (!stock || stock.device !== device || typeof stock.batch !== 'string' || stock.batch.length > 1024
    || !Number.isInteger(stock.used) || stock.used < 1 || stock.used > 16
    || typeof stock.signature !== 'string' || !/^(?:[a-f0-9]{2}){1,4627}$/.test(stock.signature)
    || !await verify(peer.publicKey, prekeyProof(peer.id, device, stock.batch),
      Uint8Array.from(stock.signature.match(/../g)!, v => parseInt(v, 16)))) throw new Error('Invalid prekey proof');
  const keys = JSON.parse(stock.batch);
  if (!Array.isArray(keys) || keys.length !== 16 || !keys.every(key => typeof key === 'string' && /^[A-Za-z0-9+/]{43}$/.test(key))) throw new Error('Invalid prekeys');
  return keys[stock.used - 1] as string;
}

export async function createMailbox(identity: Key) {
  const id = await hash(identity.publicKey);
  const jwk = 'privateKeyJwk' in identity ? JSON.parse(identity.privateKeyJwk) : null;
  const secret = 'seed' in identity ? decode(identity.seed) : decode(jwk.d.replace(/-/g, '+').replace(/_/g, '/'));
  const signing = jwk ? await crypto.subtle.importKey('jwk', jwk, ec, false, ['sign']) : ml_dsa87.keygen(secret).secretKey;
  async function sign(text: string) {
    const bytes = utf8.encode(text);
    return signing instanceof Uint8Array ? ml_dsa87.sign(bytes, signing) : new Uint8Array(await crypto.subtle.sign(ec, signing, bytes));
  }
  const root = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const derive = async (purpose: string, bits: number) => new Uint8Array(await crypto.subtle.deriveBits({
    name: 'HKDF', hash: 'SHA-256', salt: utf8.encode(id), info: utf8.encode(`roguecord:${purpose}:v1`)
  }, root, bits));
  const local = await aes(await derive('history', 256));
  const pair = ml_kem768.keygen(await derive('ml-kem-768', 512));
  const kem = encode(pair.publicKey);
  const proof = hex(await sign(certificate(id, kem)));
  return {
    id, registration: { kem, proof },
    async login({ nonce, serverId }: { nonce: string; serverId?: string }, address: string, device: string) {
      const host = serverId ? new URL(address).hostname : undefined;
      const proof = serverId ? JSON.stringify(['roguecord:inbox:v3', host, serverId, nonce, device]) : `roguecord:inbox:v2:${nonce}:${device}`;
      return { id, device, host, signature: hex(await sign(proof)) };
    },
    publish: async (device: string, keys: string[]) => ({ keys, signature: hex(await sign(prekeyProof(id, device, JSON.stringify(keys)))) }),
    store: (name: string, value: unknown) => encrypt(local, name, value),
    load: (name: string, value: string) => decrypt(local, name, value),
    async seal(peer: Bundle, packet: string, value: unknown) {
      const { cipherText, sharedSecret } = ml_kem768.encapsulate(decode(peer.kem));
      const label = `roguecord:dm:v1:${id}:${peer.id}:${packet}:${encode(cipherText)}`;
      const body = await encrypt(await aes(sharedSecret), label, value);
      const signature = await sign(label + ':' + body);
      return encode(utf8.encode(JSON.stringify([encode(cipherText), body, encode(signature)])));
    },
    async open(peer: Bundle, packet: string, wire: string) {
      const [encapsulation, body, signature] = JSON.parse(new TextDecoder().decode(decode(wire)));
      const label = `roguecord:dm:v1:${peer.id}:${id}:${packet}:${encapsulation}`;
      if (!await verify(peer.publicKey, label + ':' + body, decode(signature))) throw new Error('Invalid sender');
      return decrypt(await aes(ml_kem768.decapsulate(decode(encapsulation), pair.secretKey)), label, body);
    }
  };
}
