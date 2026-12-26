import init, { Account, Session } from '@dtelecom/vodozemac-wasm';
import { decrypt, encrypt } from './inboxCrypto';

type SessionRecord = { id: string; pickle: string };
export type Changes = Map<string, unknown>;
export type Envelope = { device: string; body: string };
type Frame = { v: number; sender: string; recipient: string; session: string; type: number; body: string };

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Reads the messages that an earlier identity of this user left on this device, without changing them.
 * `imported` names the identities whose messages these already include.
 */
export async function readHistory(id: string, legacy: (name: string, value: string) => Promise<unknown>) {
  const found = { letters: [] as unknown[], names: undefined as unknown, imported: [] as string[] };
  const open = indexedDB.open(`roguecord.inbox.${id}`);
  let missing = false;
  open.onupgradeneeded = () => { missing = true; open.transaction!.abort(); };
  let db: IDBDatabase;
  try { db = await request(open); } catch (error) { if (missing) return found; throw error; }
  try {
    let key: CryptoKey | undefined;
    if (db.objectStoreNames.contains('ratchet')) {
      const store = db.transaction('ratchet').objectStore('ratchet');
      const [stored, names, keys] = await Promise.all([request(store.get('key')), request(store.get('names')), request(store.getAllKeys())]);
      key = stored;
      if (key && names) found.names = await decrypt(key, 'names', names);
      found.imported = keys.map(String).filter(name => name.startsWith('imported:')).map(name => name.slice(9));
    }
    if (!db.objectStoreNames.contains('letters')) return found;
    for (const row of await request(db.transaction('letters').objectStore('letters').getAll())) {
      if (row.version !== 2) found.letters.push(await legacy(row.name, row.value));
      else if (key) found.letters.push(await decrypt(key, row.name, row.value));
    }
    return found;
  } finally { db.close(); }
}

// Every operation restores a disposable copy. Only a successful commit advances it.
export async function openRatchet(id: string) {
  if (typeof init === 'function') await init();
  const open = indexedDB.open(`roguecord.inbox.${id}`, 2);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains('letters')) open.result.createObjectStore('letters');
    open.result.createObjectStore('ratchet');
  };
  const db = await request(open);
  const get = (name: string) => request(db.transaction('ratchet').objectStore('ratchet').get(name));
  const stored: CryptoKey | undefined = await get('key');
  const key = stored ?? await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  async function load<T>(name: string): Promise<T | undefined> {
    const value = await get(name);
    return value === undefined ? undefined : decrypt(key, name, value);
  }
  type Row = { name: string; value: unknown };
  async function commit(changes: Changes, letter?: Row | Row[],
    options: { first?: boolean; deleteLetters?: string[] } = {}) {
    const updates = await Promise.all([...changes].map(async ([name, value]) => ({ name,
      data: value === undefined ? undefined : await encrypt(key, name, value) })));
    const rows = await Promise.all((letter ? [letter].flat() : []).map(async ({ name, value }) =>
      ({ name, version: 2, value: await encrypt(key, name, value) })));
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['ratchet', 'letters'], 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore('ratchet');
      if (options.first) store.add(key, 'key');
      for (const { name, data } of updates) {
        if (data === undefined) store.delete(name); else store.put(data, name);
      }
      const letters = tx.objectStore('letters');
      for (const name of options.deleteLetters ?? []) letters.delete(name);
      for (const row of rows) letters.put(row, row.name);
    });
  }
  async function account() {
    const value = await load<string>('account');
    if (!value) throw new Error('Missing device account');
    return Account.fromPickle(value);
  }
  const initial = stored ? await account() : new Account();
  const device: string = JSON.parse(initial.identityKeys()).curve25519;
  if (!stored) await commit(new Map([['account', initial.pickle()]]), undefined, { first: true });
  initial.free();

  return {
    device, commit, load,
    /** Everything with a name that starts like this. */
    async list<T>(prefix: string): Promise<[string, T][]> {
      const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
      const store = db.transaction('ratchet').objectStore('ratchet');
      const [names, values] = await Promise.all([request(store.getAllKeys(range)), request(store.getAll(range))]);
      return Promise.all(names.map(async (name, index): Promise<[string, T]> => [String(name), await decrypt(key, String(name), values[index])]));
    },
    close: () => db.close(),
    async history(legacy: (name: string, value: string) => Promise<unknown>) {
      const rows = await request(db.transaction('letters').objectStore('letters').getAll());
      const letters = [];
      for (const row of rows) {
        if (row.version === 2) letters.push(await decrypt(key, row.name, row.value));
        else {
          const value = await legacy(row.name, row.value);
          await commit(new Map(), { name: row.name, value });
          letters.push(value);
        }
      }
      return letters;
    },
    async prekeys() {
      const a = await account();
      try {
        a.generateOneTimeKeys(16);
        const keys = Object.values<string>(JSON.parse(a.oneTimeKeys()).curve25519);
        a.markKeysAsPublished();
        await commit(new Map([['account', a.pickle()]]));
        return keys;
      } finally { a.free(); }
    },
    async outgoing(peer: string, target: string, packet: string, content: unknown, claim: () => Promise<string>) {
      const name = `sessions:${peer}:${target}`;
      const records = await load<SessionRecord[]>(name) ?? [];
      let session: Session;
      if (records[0]) session = Session.fromPickle(records[0].pickle);
      else {
        const otk = await claim();
        const a = await account();
        try { session = a.createOutboundSession(target, otk); } finally { a.free(); }
      }
      try {
        const { type, body } = JSON.parse(session.encrypt(JSON.stringify([id, peer, packet, content])));
        records[0] = { id: session.sessionId(), pickle: session.pickle() };
        const frame: Frame = { v: 2, sender: device, recipient: target, session: session.sessionId(), type, body };
        return { frame, changes: new Map<string, unknown>([[name, records]]) };
      } finally { session.free(); }
    },
    async incoming(peer: string, packet: string, frame: Frame) {
      if (frame?.v !== 2 || frame.recipient !== device || !/^[a-zA-Z0-9+/]{43}$/.test(frame.sender)
        || ![0, 1].includes(frame.type) || typeof frame.body !== 'string') throw new Error('Invalid ratchet envelope');
      const name = `sessions:${peer}:${frame.sender}`;
      const records = await load<SessionRecord[]>(name) ?? [];
      const existing = records.find(record => record.id === frame.session);
      const changes: Changes = new Map();
      let session: Session;
      let text: string;
      if (existing) {
        session = Session.fromPickle(existing.pickle);
        try { text = session.decrypt(frame.type, frame.body); } catch (error) { session.free(); throw error; }
      } else {
        if (frame.type !== 0) throw new Error('Unknown session');
        const a = await account();
        try {
          const result = a.createInboundSession(frame.body);
          try {
            if (result.senderIdentityKey !== frame.sender) throw new Error('Device mismatch');
            text = result.plaintext;
            changes.set('account', a.pickle());
            session = result.takeSession();
          } finally { result.free(); }
        } finally { a.free(); }
      }
      try {
        const [from, to, ref, content] = JSON.parse(text);
        if (from !== peer || to !== id || ref !== packet || session.sessionId() !== frame.session) throw new Error('Message binding mismatch');
        // Simultaneous initiations can create two sessions. Keep delayed packets decryptable.
        const updated = { id: frame.session, pickle: session.pickle() };
        const next = [updated, ...records.filter(r => r.id !== updated.id)].slice(0, 4);
        changes.set(name, next);
        return { content, changes };
      } finally { session.free(); }
    }
  };
}
