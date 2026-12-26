import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { startServer, type TestServer } from './harness';

let server: TestServer;
let admin: Person, anna: Person, ben: Person, cara: Person;
let files: typeof import('../src/ws/inboxFiles');
const MB = 1024 * 1024;
const newDevice = () => crypto.randomBytes(32).toString('base64').slice(0, 43);

/** A member whose devices can open an inbox. */
async function enroll(name: string) {
  const { createMailbox } = await import('../../client/src/utils/inboxCrypto');
  const seed = crypto.randomBytes(32);
  const pair = ml_dsa87.keygen(seed);
  const box = await createMailbox({ algorithm: 'ML-DSA-87', publicKey: 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64'), seed: seed.toString('base64') });
  const guild = await server.member(name, undefined, pair);
  await guild.send('dm:register', box.registration);
  async function open(device = newDevice()) {
    const socket = server.connect();
    await socket.send('dm:hello', {});
    await socket.send('dm:login', await box.login(socket.last('dm:challenge'), 'wss://chat.example', device));
    await socket.send('dm:publish', await box.publish(device, Array.from({ length: 16 }, newDevice)));
    let count = 0;
    return {
      ...socket, device,
      /** Sends a request and returns the answer to it. */
      async ask(type: string, payload: object = {}) {
        const request = String(++count);
        await socket.send(`dm:${type}`, { ...payload, request });
        const answer = socket.messages.filter((message) => message.payload?.request === request).at(-1);
        assert.ok(answer, `${type} was not answered`);
        return { type: answer.type.slice(3) as string, ...answer.payload };
      },
      events: () => socket.messages.filter(({ type }) => type === 'dm:call_event').map(({ payload }) => payload.event as string)
    };
  }
  return { guild, box, id: box.id, open, inbox: await open() };
}
type Person = Awaited<ReturnType<typeof enroll>>;
type Inbox = Person['inbox'];

const settings = { files: true, calls: true, file_size: 1, file_quota: 2, file_days: 30 };
const change = (next: object) => admin.guild.send('update_inbox_settings', { ...settings, ...next });
const stored = () => { const folder = join(server.directory, 'inbox-files'); return existsSync(folder) ? readdirSync(folder) : []; };
async function upload(inbox: Inbox, data: Buffer) {
  const { name, error } = await inbox.ask('file_begin', { size: data.length });
  assert.equal(error, undefined);
  for (let offset = 0; offset < data.length; offset += 512 * 1024) {
    const { received } = await inbox.ask('file_write', { name, offset, data: data.subarray(offset, offset + 512 * 1024).toString('base64') });
    assert.equal(received, Math.min(data.length, offset + 512 * 1024));
  }
  return name as string;
}
async function download(inbox: Inbox, name: string) {
  const parts: Buffer[] = [];
  let loaded = 0;
  for (;;) {
    const part = await inbox.ask('file_read', { name, offset: loaded });
    if (part.type === 'refused') return part.error as string;
    parts.push(Buffer.from(part.data, 'base64'));
    loaded += parts.at(-1)!.length;
    if (loaded >= part.size) return Buffer.concat(parts);
  }
}

before(async () => {
  server = await startServer();
  files = require('../src/ws/inboxFiles');
  [admin, anna, ben, cara] = [await enroll('Admin'), await enroll('Anna'), await enroll('Ben'), await enroll('Cara')];
  await server.makeAdmin(admin.guild.id);
});
after(() => { for (const person of [admin, anna, ben, cara]) person?.inbox.leave(); });

test('new servers relay files and calls; only admins change that, and everybody hears of it', async () => {
  assert.deepEqual(anna.inbox.last('dm:features'), { files: { max: 25 * MB + 1600, days: 30 }, calls: true });
  await ben.guild.send('get_inbox_settings', {});
  assert.equal(ben.guild.last('inbox_settings'), undefined);
  await ben.guild.send('update_inbox_settings', settings);
  assert.ok(ben.guild.last('error'));
  for (const wrong of [{ files: 1 }, { file_size: 0 }, { file_size: 1.5 }, { file_size: 5000 }, { file_quota: '5' }, { file_days: 1000 }, { calls: undefined }, { file_size: 20, file_quota: 10 }]) {
    admin.guild.clear();
    await change(wrong);
    assert.ok(admin.guild.last('error'), JSON.stringify(wrong));
  }
  await admin.guild.send('update_inbox_settings', null);
  await change({});
  assert.equal(admin.guild.last('inbox_settings').file_size, 1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(anna.inbox.last('dm:features'), { files: { max: MB + 64, days: 30 }, calls: true });
  const [entry] = await server.database.db.all<{ action: string }>("SELECT action FROM audit_log WHERE action='server.inbox_settings'");
  assert.ok(entry);
});

test('a file goes up in parts, comes down by its name, and only its owner deletes it', async () => {
  const data = crypto.randomBytes(MB + 64);
  const name = await upload(anna.inbox, data);
  assert.deepEqual(await download(ben.inbox, name), data);
  await ben.inbox.send('dm:file_delete', { name });
  assert.deepEqual(await download(ben.inbox, name), data);
  await anna.inbox.send('dm:file_delete', { name });
  assert.match(String(await download(ben.inbox, name)), /does not have this file/);
  assert.deepEqual(stored(), []);
});

test('nobody writes to files of others, in the wrong order or too much', async () => {
  const { name } = await anna.inbox.ask('file_begin', { size: 100 });
  const part = Buffer.alloc(50, 1).toString('base64');
  const refused = async (inbox: Inbox, type: string, payload: object) => assert.equal((await inbox.ask(type, payload)).type, 'refused', JSON.stringify(payload).slice(0, 80));
  await refused(ben.inbox, 'file_write', { name, offset: 0, data: part });
  await refused(ben.inbox, 'file_read', { name, offset: 0 });
  for (const wrong of [
    { offset: 50, data: part }, { offset: -1, data: part }, { offset: '0', data: part }, { offset: 0, data: '' }, { offset: 0, data: '!!' }, { offset: 0 },
    { offset: 0, data: Buffer.alloc(101).toString('base64') }, { offset: 0, data: 'A'.repeat(800_000) }
  ]) await refused(anna.inbox, 'file_write', { name, ...wrong });
  assert.equal((await anna.inbox.ask('file_write', { name, offset: 0, data: part })).received, 50);
  await refused(anna.inbox, 'file_write', { name, offset: 0, data: part });
  assert.equal((await anna.inbox.ask('file_write', { name, offset: 50, data: part })).received, 100);
  await refused(anna.inbox, 'file_write', { name, offset: 100, data: part });
  for (const offset of [-1, 100, 1.5, '0', undefined]) await refused(ben.inbox, 'file_read', { name, offset });
  for (const wrong of ['../roguecord.db', '..', '', null, 5, 'a'.repeat(63)]) await refused(ben.inbox, 'file_read', { name: wrong, offset: 0 });
  for (const size of [0, 16, -5, 1.5, '100', null, MB + 65, Infinity]) await refused(anna.inbox, 'file_begin', { size });
  // Members without an inbox connection and strangers cannot do anything.
  const stranger = server.connect();
  await stranger.send('dm:file_begin', { size: 100, request: '1' });
  await anna.guild.send('dm:file_begin', { size: 100, request: '1' });
  assert.ok(![...stranger.messages, ...anna.guild.messages].some(({ type }) => type.startsWith('dm:file')));
  await anna.inbox.send('dm:file_delete', { name });
});

test('each member has limited space, also for many uploads at once', async () => {
  const answers = await Promise.all(Array.from({ length: 6 }, () => ben.inbox.ask('file_begin', { size: MB })));
  const ready = answers.filter(({ type }) => type === 'file_ready');
  assert.equal(ready.length, 2);
  assert.match(answers.find(({ type }) => type === 'refused')!.error, /space for private files/);
  assert.equal((await cara.inbox.ask('file_begin', { size: MB })).type, 'file_ready');
  for (const { name } of ready) await ben.inbox.send('dm:file_delete', { name });
  assert.equal((await ben.inbox.ask('file_begin', { size: MB })).type, 'file_ready');
});

test('old files, unfinished ones and leftovers are cleaned up', async () => {
  await server.database.db.run('DELETE FROM dm_files');
  const done = await upload(anna.inbox, crypto.randomBytes(500));
  const { name: unfinished } = await anna.inbox.ask('file_begin', { size: 500 });
  await anna.inbox.ask('file_write', { name: unfinished, offset: 0, data: 'AAAA' });
  const orphan = 'f'.repeat(64);
  writeFileSync(join(server.directory, 'inbox-files', orphan), 'x');
  await files.pruneInboxFiles(Date.now() + 2 * 60 * 60_000);
  assert.deepEqual(stored(), [done]);
  await files.pruneInboxFiles(Date.now() + 31 * 24 * 60 * 60_000);
  assert.deepEqual(stored(), []);
});

test('files go when their owner leaves, and none are taken when it is turned off', async () => {
  const dora = await enroll('Dora');
  const name = await upload(dora.inbox, crypto.randomBytes(500));
  await dora.guild.send('dm:leave', {});
  await dora.inbox.send('dm:leave', {});
  assert.ok(!stored().includes(name));
  await change({ files: false, calls: false });
  assert.match((await anna.inbox.ask('file_begin', { size: 100 })).error, /does not take files/);
  assert.match((await anna.inbox.ask('call_open', { peer: ben.id })).error, /does not relay calls/);
  await change({});
});

test('a call rings on all devices of one person, one takes it, and others learn nothing', async () => {
  const phone = await ben.open();
  const { room } = await anna.inbox.ask('call_open', { peer: ben.id });
  for (const type of ['call_check', 'call_join', 'call_leave', 'call_media', 'call_return']) {
    assert.equal((await cara.inbox.ask(type, { room })).error, 'This call is over.', type);
    assert.equal((await cara.inbox.ask(type, { room: 'x' })).error, 'This call is over.', type);
  }
  // The caller cannot take their own call or start alone.
  for (const type of ['call_check', 'call_join', 'call_media']) assert.equal((await anna.inbox.ask(type, { room })).type, 'refused', type);
  assert.equal((await ben.inbox.ask('call_check', { room })).type, 'call_answer');
  assert.equal((await phone.ask('call_check', { room })).type, 'call_answer');
  assert.equal((await phone.ask('call_join', { room })).type, 'call_answer');
  assert.deepEqual([anna.inbox.events(), ben.inbox.events(), phone.events()], [['joined'], ['taken'], []]);
  assert.equal((await ben.inbox.ask('call_join', { room })).type, 'refused');
  assert.equal((await ben.inbox.ask('call_media', { room })).type, 'refused');
  // Another device of the same person does not end it.
  await ben.inbox.ask('call_leave', { room });
  assert.equal((await phone.ask('call_return', { room })).type, 'call_answer');
  await phone.ask('call_leave', { room });
  assert.equal(anna.inbox.events().at(-1), 'closed');
  assert.equal((await anna.inbox.ask('call_leave', { room })).error, 'This call is over.');
  assert.equal(cara.inbox.events().length, 0);
  phone.leave();
});

test('declining ends a call, a dropped connection can come back, and a caller who is gone stops ringing', async () => {
  let { room } = await anna.inbox.ask('call_open', { peer: ben.id });
  await ben.inbox.ask('call_leave', { room });
  assert.equal(anna.inbox.events().at(-1), 'closed');

  ({ room } = await anna.inbox.ask('call_open', { peer: ben.id }));
  await ben.inbox.ask('call_join', { room });
  ben.inbox.leave();
  ben.inbox = await ben.open(ben.inbox.device);
  const other = await ben.open();
  assert.equal((await other.ask('call_return', { room })).type, 'refused');
  assert.equal((await ben.inbox.ask('call_return', { room })).type, 'call_answer');
  await ben.inbox.ask('call_leave', { room });
  other.leave();

  const tablet = await anna.open();
  ({ room } = await tablet.ask('call_open', { peer: ben.id }));
  ben.inbox.clear();
  tablet.leave();
  assert.equal((await ben.inbox.ask('call_check', { room })).type, 'refused');
});

test('nobody calls people who are not here, themselves, or all the time', async () => {
  for (const peer of [cara.id, 'f'.repeat(64), '', null, 5, { a: 1 }]) assert.equal((await cara.inbox.ask('call_open', { peer })).type, 'refused', String(peer));
  let refused = '';
  for (let i = 0; i < 20 && !refused; i++) {
    const answer = await cara.inbox.ask('call_open', { peer: anna.id });
    if (answer.error) refused = answer.error;
    else await cara.inbox.ask('call_leave', { room: answer.room });
  }
  assert.match(refused, /Too many calls/);
});

test('the longest message still fits into a packet', async () => {
  await import('fake-indexeddb/auto');
  const { openRatchet } = await import('../../client/src/utils/inboxRatchet');
  const { checkBundle, randomId } = await import('../../client/src/utils/inboxCrypto');
  const { MAX_CONTENT_BYTES } = await import('../../client/src/utils/inboxContent');
  const key = await checkBundle(ben.id, await (async () => {
    await anna.inbox.send('dm:key', { peer: ben.id });
    return anna.inbox.last('dm:key').bundle;
  })());
  const [from, to] = [await openRatchet(anna.id), await openRatchet(ben.id)];
  const [prekey] = await to.prekeys();
  const content = { text: '' };
  content.text = 'x'.repeat(MAX_CONTENT_BYTES - JSON.stringify(content).length);
  const id = randomId();
  const { frame } = await from.outgoing(ben.id, to.device, id, content, async () => prekey!);
  const packet = await anna.box.seal(key, id, frame);
  assert.ok(packet.length <= 49_152, `${packet.length}`);
  from.close();
  to.close();
});
