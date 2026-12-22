import { computed, ref } from 'vue';
import { isTauri } from './isTauri.ts';

const storageKey = 'roguecord.identity.v2';
const latest = 'ML-DSA-87';
const legacy = 'ECDSA-P256-SHA256';
const maxHistory = 128;
const encoder = new TextEncoder();
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const keyId = async (key: Key) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(key.publicKey))));
const ecdsa = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

export type Key = { publicKey: string } & (
  | { algorithm: typeof latest; seed: string }
  | { algorithm: typeof legacy; privateKeyJwk: string }
);
type Vault = { version: 2; current: Key; previous: Key[] };

async function derive(seed: string) {
  const { ml_dsa87 } = await import('@noble/post-quantum/ml-dsa.js');
  return ml_dsa87.keygen(Uint8Array.from(atob(seed), c => c.charCodeAt(0)));
}

async function generate(): Promise<Key> {
  const seed = base64(crypto.getRandomValues(new Uint8Array(32)));
  const pair = await derive(seed);
  return { algorithm: latest, seed, publicKey: `ml-dsa-87:${base64(pair.publicKey)}` };
}

async function sign(key: Key, message: string) {
  const bytes = encoder.encode(message);
  if (key.algorithm === latest) {
    const { ml_dsa87 } = await import('@noble/post-quantum/ml-dsa.js');
    const pair = await derive(key.seed);
    return hex(ml_dsa87.sign(bytes, pair.secretKey));
  }
  const privateKey = await crypto.subtle.importKey('jwk', JSON.parse(key.privateKeyJwk), ecdsa, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign(ecdsa, privateKey, bytes)));
}

async function validateKey(key: Key): Promise<Key> {
  const { publicKey, algorithm } = key;
  if (algorithm === latest && typeof key.seed === 'string' && key.seed.length === 44) {
    const pair = await derive(key.seed);
    if (publicKey === `ml-dsa-87:${base64(pair.publicKey)}`) return { algorithm, publicKey, seed: key.seed };
  } else if (algorithm === legacy && typeof key.privateKeyJwk === 'string') {
    const jwk = JSON.parse(key.privateKeyJwk);
    const privateKey = await crypto.subtle.importKey('jwk', jwk, ecdsa, false, ['sign']);
    const verifier = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, ecdsa, true, ['verify']);
    const spki = base64(new Uint8Array(await crypto.subtle.exportKey('spki', verifier)));
    const pem = `-----BEGIN PUBLIC KEY-----\n${spki.match(/.{1,64}/g)?.join('\n')}\n-----END PUBLIC KEY-----`;
    const probe = crypto.getRandomValues(new Uint8Array(32));
    const signature = await crypto.subtle.sign(ecdsa, privateKey, probe);
    if (publicKey === pem && await crypto.subtle.verify(ecdsa, verifier, signature, probe)) {
      return { algorithm, publicKey, privateKeyJwk: key.privateKeyJwk };
    }
  }
  throw new Error('Unsupported or mismatched identity keys.');
}

async function parseVault(text: string): Promise<Vault> {
  const value = JSON.parse(text);
  if (value?.version === 1 && value.algorithm === legacy) {
    return { version: 2, current: await validateKey(value), previous: [] };
  }
  if (value?.version !== 2 || !Array.isArray(value.previous) || value.previous.length > maxHistory) {
    throw new Error('Invalid or unsupported identity vault.');
  }
  const current = await validateKey(value.current);
  const previous = await Promise.all<Key>(value.previous.map(validateKey));
  const unique = new Set([current, ...previous].map(key => key.publicKey));
  if (unique.size !== previous.length + 1 || (previous.length && current.algorithm !== latest)) {
    throw new Error('Invalid identity key history.');
  }
  return { version: 2, current, previous };
}

export function useIdentityVault() {
  const desktop = isTauri();
  const identityLocation = desktop ? '~/.roguecord/identity.json' : 'Browser local storage';
  const identityInfo = ref<{ algorithm: string; fingerprint: string; retained: number } | null>(null);
  const identityLoadError = ref('');
  // Keep the private key material out of reactive store state and devtools snapshots.
  let vault: Vault | null = null;
  let raw: string | null = null;

  async function read() {
    if (!desktop) return localStorage.getItem(storageKey);
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string | null>('read_identity_vault');
  }

  async function adopt(next: Vault, contents: string) {
    const fingerprint = await keyId(next.current);
    vault = next;
    raw = contents;
    identityInfo.value = { algorithm: next.current.algorithm, fingerprint, retained: next.previous.length };
    identityLoadError.value = '';
  }

  async function save(next: Vault) {
    const contents = JSON.stringify(next);
    if (desktop) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('write_identity_vault', { contents, expected: raw });
    } else {
      if (localStorage.getItem(storageKey) !== raw) throw new Error('Identity changed in another tab. Reload before continuing.');
      localStorage.setItem(storageKey, contents);
    }
    await adopt(next, contents);
  }

  async function load() {
    const contents = await read();
    if (contents !== null) {
      if (raw !== contents) await adopt(await parseVault(contents), contents);
    } else if (vault) {
      throw new Error('Identity vault was removed. Restore your backup before reconnecting.');
    }
    const publicKey = localStorage.getItem('publicKey');
    const privateKeyJwk = localStorage.getItem('privateKey');
    if (publicKey === null && privateKeyJwk === null) return;
    if (!publicKey || !privateKeyJwk) throw new Error('Incomplete legacy identity. Restore your backup.');
    if (!vault) {
      const current = await validateKey({ algorithm: legacy, publicKey, privateKeyJwk });
      await save({ version: 2, current, previous: [] });
    }
    if (vault?.current.publicKey === publicKey) {
      localStorage.removeItem('privateKey');
      localStorage.removeItem('publicKey');
    }
  }

  function locked<T>(operation: () => Promise<T>) {
    return navigator.locks ? navigator.locks.request(storageKey, operation) : operation();
  }

  const ready = locked(load).catch(() => {
    identityLoadError.value = 'Cannot load the identity vault. Check storage access or restore a backup.';
  });

  async function rotateIdentity() {
    await ready;
    await locked(async () => {
      if (!vault) throw new Error('No identity available.');
      if (vault.previous.length >= maxHistory) throw new Error('Key history is full. No keys were removed.');
      await save({ version: 2, current: await generate(), previous: [vault.current, ...vault.previous] });
    });
  }

  async function importStoredIdentity(text: string) {
    await ready;
    const next = await parseVault(text);
    await locked(async () => {
      let unreadable = false;
      if (identityLoadError.value) {
        try { raw = await read(); } catch (error) {
          if (!desktop) throw error;
          unreadable = true;
        }
      }
      if (unreadable) {
        // For example after a Windows password reset. The app keeps the old file next to the new one.
        const contents = JSON.stringify(next);
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('replace_identity_vault', { contents });
        await adopt(next, contents);
      } else await save(next);
      localStorage.removeItem('privateKey');
      localStorage.removeItem('publicKey');
    });
  }

  async function prepareAuthentication() {
    await ready;
    await locked(async () => {
      await load();
      if (!vault) await save({ version: 2, current: await generate(), previous: [] });
    });
    if (!vault) throw new Error('No identity available.');
    const { current, previous } = vault;
    const previousKeyIds = await Promise.all(previous.map(keyId));
    const publicKey = current.publicKey;
    return {
      publicKey, previousKeyIds,
      // `address` must be what this app connected to, never something the server sent.
      async respond({ challenge, previousKeyId, serverId }: { challenge: string; previousKeyId?: string; serverId?: string }, address: string) {
        if (typeof challenge !== 'string' || !/^[0-9a-f]{64}$/.test(challenge) || current !== vault?.current) {
          throw new Error('Invalid or expired identity challenge.');
        }
        // Servers without an id predate bound proofs. Updated servers refuse the unbound form.
        const host = serverId ? new URL(address).hostname : undefined;
        if (previousKeyId === undefined) {
          const proof = serverId ? JSON.stringify(['roguecord:auth:v2', host, serverId, challenge, publicKey]) : challenge;
          return { host, signature: await sign(current, proof) };
        }
        const old = previous[previousKeyIds.indexOf(previousKeyId)];
        if (!old) throw new Error('Server requested an unknown previous key.');
        const proof = JSON.stringify(serverId
          ? ['roguecord:rotate:v2', host, serverId, challenge, previousKeyId, publicKey]
          : ['roguecord:rotate:v1', challenge, previousKeyId, publicKey]);
        return { host, signature: await sign(current, proof), previousSignature: await sign(old, proof) };
      }
    };
  }

  return {
    inboxKeys: () => vault ?? undefined,
    identityInfo, identityLocation, identityLoadError, rotateIdentity, prepareAuthentication, importStoredIdentity,
    hasStoredIdentity: computed(() => !!identityInfo.value),
    canUpgradeIdentity: computed(() => !!identityInfo.value && identityInfo.value.algorithm !== latest),
    getStoredIdentityExport: () => raw ? { ...JSON.parse(raw), exportedAt: new Date().toISOString() } : null
  };
}
