import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { checkMedia } from '../src/expressions/media';
import { customEmojiText, readExpressionName, suggestExpressionName } from '../src/expressions/rules';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let http: Server;
let address: string;
type Member = Awaited<ReturnType<TestServer['member']>>;
let admin: Member;
let helper: Member;
let member: Member;

const chunk = (type: string, data = Buffer.alloc(0)) => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  // Nobody looks at the checksum here.
  return Buffer.concat([size, Buffer.from(type), data, Buffer.alloc(4)]);
};
function png(width = 32, height = 32, frames = 0) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  const control = Buffer.alloc(8);
  control.writeUInt32BE(frames);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    ...(frames ? [chunk('acTL', control)] : []), chunk('IDAT', deflateSync(Buffer.alloc(8))), chunk('IEND')]);
}
function gif(frames: number, width = 16) {
  const frame = [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
  return Buffer.from([...Buffer.from('GIF89a'), width, 0, 16, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255, ...Array(frames).fill(frame).flat(), 0x3b]);
}
function wav(seconds: number, rate = 16_000) {
  const size = Math.round(seconds * rate) * 2;
  const data = Buffer.alloc(44 + size);
  data.write('RIFF', 0); data.writeUInt32LE(36 + size, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(size, 40);
  return data;
}

async function create(c: Member, kind: string, name: string, data: Buffer, more = {}) {
  c.clear();
  await c.send('create_expression', { kind, name, data_base64: data.toString('base64'), request_id: 'r', ...more });
  return c.last('expression_saved')?.expression;
}
const problem = (c: Member) => (c.last('error') ?? c.last('sound_refused'))?.message as string | undefined;
const files = () => {
  const folder = join(s.directory, 'files', 'expressions');
  return existsSync(folder) ? readdirSync(folder) : [];
};

before(async () => {
  s = await startServer();
  const { serveExpression } = require('../src/storage/expressionFiles') as typeof import('../src/storage/expressionFiles');
  http = createServer(async (req, res) => {
    if (!await serveExpression(req, res, new URL(req.url!, 'http://x').pathname)) res.writeHead(418).end();
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  admin = await s.member('Admin');
  await s.makeAdmin(admin.id);
  helper = await s.member('Helper');
  await s.grant(helper.id, ['manage_expressions']);
  member = await s.member('Member');
});
after(() => { http.close(); });

test('files are what their content says, not what somebody claims', () => {
  assert.deepEqual(checkMedia('emoji', png()), { extension: 'png', mimeType: 'image/png', animated: false });
  assert.deepEqual(checkMedia('emoji', png(32, 32, 3)), { extension: 'png', mimeType: 'image/png', animated: true });
  assert.deepEqual(checkMedia('emoji', gif(1)), { extension: 'gif', mimeType: 'image/gif', animated: false });
  assert.deepEqual(checkMedia('sticker', gif(3)), { extension: 'gif', mimeType: 'image/gif', animated: true });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 64, 0, 48, 3, 1, 0, 0]);
  assert.deepEqual(checkMedia('emoji', jpeg), { extension: 'jpg', mimeType: 'image/jpeg', animated: false });
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0); webp.writeUInt32LE(22, 4); webp.write('WEBPVP8X', 8); webp.writeUInt32LE(10, 16);
  webp[20] = 2; webp[24] = 99; webp[27] = 49;
  assert.deepEqual(checkMedia('sticker', webp), { extension: 'webp', mimeType: 'image/webp', animated: true });
  assert.deepEqual(checkMedia('sound', wav(1)), { extension: 'wav', mimeType: 'audio/wav', animated: false });

  for (const bad of [
    Buffer.alloc(0), Buffer.from('x'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    Buffer.from('<html><script>alert(1)</script></html>'), Buffer.concat([png(), Buffer.from('<script>')]), png().subarray(0, 40),
    png(0, 5), png(5000, 10), wav(1), Buffer.alloc(300 * 1024), gif(0), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])
  ]) assert.equal(typeof checkMedia('emoji', bad), 'string', bad.subarray(0, 20).toString('latin1'));

  const lying = wav(6, 8000);
  lying.writeUInt32LE(48_000, 24);
  const stretched = wav(1);
  stretched.writeUInt32LE(10, 40);
  for (const bad of [wav(5.1), wav(0), lying, stretched, png(), Buffer.concat([wav(1), Buffer.alloc(2)])]) assert.equal(typeof checkMedia('sound', bad), 'string');
});

test('names fit into texts, and file names become free names', () => {
  assert.equal(readExpressionName('emoji', ' party_1 '), 'party_1');
  for (const bad of ['a', 'two words', 'a:b', '<b>', 'x'.repeat(33), 5, null, 'ümlaut']) assert.equal(readExpressionName('emoji', bad), null, String(bad));
  assert.equal(readExpressionName('sticker', 'Über  cool!'), 'Über cool!');
  for (const bad of ['*bold*', '@everyone', '<@id>', '||x||', 'a\nb', '   ', '..', 'https://a.b']) assert.equal(readExpressionName('sticker', bad), null, bad);
  assert.equal(suggestExpressionName('emoji', 'Größe – neu.final.png', new Set()), 'Gro_e_neu_final');
  assert.equal(suggestExpressionName('emoji', 'cat.png', new Set(['cat', 'cat_2'])), 'cat_3');
  assert.equal(suggestExpressionName('emoji', '猫.png', new Set()), 'emoji');
  assert.equal(suggestExpressionName('sticker', 'happy_cat*.webp', new Set(['happy cat'])), 'happy cat 2');
  assert.equal(suggestExpressionName('sound', `${'a'.repeat(50)}.mp3`, new Set(['a'.repeat(32)])).length, 32);
});

test('only members with the right can upload, and everybody hears of it', async () => {
  assert.equal(await create(member, 'emoji', 'nope', png()), undefined);
  assert.match(problem(member)!, /cannot change/);
  assert.equal(files().length, 0);

  const emoji = await create(helper, 'emoji', 'party', png());
  assert.equal(helper.last('expression_saved').request_id, 'r');
  assert.deepEqual({ ...emoji, id: 0, url: 0 }, { id: 0, kind: 'emoji', name: 'party', emoji: null, volume: 100, animated: false, url: 0, creator_id: helper.id });
  assert.deepEqual(member.last('expression_updated').expression, emoji);
  await member.send('get_expressions', {});
  assert.deepEqual(member.last('expressions_list').expressions, [emoji]);
  assert.equal(files().length, 1);
  const entry = await s.database.db.get<any>("SELECT * FROM audit_log WHERE action = 'emoji.create'");
  assert.deepEqual([entry.actor_id, entry.target_name], [helper.id, 'party']);

  const stranger = s.connect();
  await stranger.send('get_expressions', {});
  await stranger.send('create_expression', { kind: 'emoji', name: 'x1', data_base64: png().toString('base64') });
  assert.equal(stranger.messages.length, 0);
});

test('nonsense is refused and leaves no files', async () => {
  const before = files().length;
  for (const payload of [
    null, {}, { kind: 'emoji' }, { kind: 'video', name: 'abc' }, { kind: 'constructor', name: 'abc' }, { kind: ['emoji'], name: 'abc' },
    { kind: 'emoji', name: 'PARTY', data_base64: png().toString('base64') }, { kind: 'emoji', name: 'ok_1' }, { kind: 'emoji', name: 'ok_1', data_base64: 7 },
    { kind: 'emoji', name: 'ok_1', data_base64: 'A'.repeat(400_000) }, { kind: 'emoji', name: 'ok_1', data_base64: Buffer.from('<svg/>').toString('base64') },
    { kind: 'sound', name: 'ok', volume: 101, data_base64: wav(1).toString('base64') }, { kind: 'sound', name: 'ok', emoji: 'text', data_base64: wav(1).toString('base64') }
  ]) {
    helper.clear();
    await helper.send('create_expression', payload);
    assert.ok(problem(helper), JSON.stringify(payload));
    assert.doesNotMatch(problem(helper)!, /Internal/, JSON.stringify(payload));
  }
  assert.equal(files().length, before);
  assert.equal((await s.models.getExpressions()).length, 1);
});

test('a server can only have so many, also when many come at once', async () => {
  const { EXPRESSION_RULES } = require('../src/expressions/rules') as typeof import('../src/expressions/rules');
  const { count } = EXPRESSION_RULES.sticker;
  EXPRESSION_RULES.sticker.count = 2;
  const names = ['one', 'two', 'three', 'four'];
  helper.clear();
  await Promise.all(names.map((name) => helper.send('create_expression', { kind: 'sticker', name, data_base64: png().toString('base64') })));
  EXPRESSION_RULES.sticker.count = count;
  const stickers = (await s.models.getExpressions()).filter(({ kind }) => kind === 'sticker');
  assert.equal(stickers.length, 2);
  assert.match(problem(helper)!, /already has/);
  assert.equal(files().length, 3);
  for (const { id } of stickers) await helper.send('delete_expression', { id });
  assert.equal(files().length, 1);
});

test('members change their own and those of lower members only', async () => {
  const mine = await create(helper, 'sound', 'Horn', wav(1), { emoji: '📯', volume: 60 });
  const high = await create(admin, 'emoji', 'crown', png());
  assert.deepEqual([mine.emoji, mine.volume], ['📯', 60]);

  await member.send('delete_expression', { id: mine.id });
  assert.match(problem(member)!, /cannot change/);
  helper.clear();
  await helper.send('update_expression', { id: high.id, name: 'mine' });
  await helper.send('delete_expression', { id: high.id });
  assert.equal(helper.messages.filter(({ type }) => type === 'error').length, 2);
  assert.match(problem(helper)!, /only change your own/);

  member.clear();
  await helper.send('update_expression', { id: mine.id, name: 'Loud horn', volume: 100 });
  assert.deepEqual(member.last('expression_updated').expression, { ...mine, name: 'Loud horn', volume: 100 });
  helper.clear();
  await helper.send('update_expression', { id: mine.id, emoji: null });
  assert.equal(helper.last('expression_saved').expression.emoji, null);
  for (const more of [{ volume: 0 }, { volume: 1.5 }, { emoji: '<b>' }, { name: '*' }, { name: null }]) {
    helper.clear();
    await helper.send('update_expression', { id: mine.id, ...more });
    assert.ok(problem(helper), JSON.stringify(more));
  }
  helper.clear();
  await helper.send('update_expression', { id: (await s.models.getExpressions())[0]!.id, name: 'Crown' });
  assert.match(problem(helper)!, /already an emoji called/);

  // The admin may change everything. Without the right, not even the own ones can be changed.
  await admin.send('delete_expression', { id: mine.id });
  assert.deepEqual(member.last('expression_deleted'), { id: mine.id });
  assert.equal(await s.models.getExpression(mine.id), undefined);
  const audits = await s.database.db.all<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'sound.%' ORDER BY id");
  assert.deepEqual(audits.map(({ action }) => action), ['sound.create', 'sound.update', 'sound.update', 'sound.delete']);
});

test('files are served for good, with a type no browser runs', async () => {
  const emoji = await create(helper, 'emoji', 'served', gif(2));
  assert.equal(emoji.animated, true);
  const response = await fetch(address + emoji.url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/gif');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.match(response.headers.get('cache-control')!, /immutable/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), gif(2));
  assert.equal((await fetch(address + emoji.url, { method: 'HEAD' })).headers.get('content-length'), String(gif(2).length));
  assert.equal((await fetch(address + emoji.url, { method: 'POST' })).status, 405);
  for (const path of ['/expressions/', '/expressions/..%2f..%2froguecord.db', '/expressions/nothing.png', emoji.url.replace('.gif', '.svg'), emoji.url.replace('.gif', '.png')]) {
    assert.equal((await fetch(address + path)).status, 404, path);
  }
  assert.equal((await fetch(address + '/else')).status, 418);
  await helper.send('delete_expression', { id: emoji.id });
  assert.equal((await fetch(address + emoji.url)).status, 404);
});

test('reactions with custom emoji go by id, whatever they are called', async () => {
  const emoji = await create(helper, 'emoji', 'wave', png());
  const channel = await s.channel();
  await member.send('send_message', { channel_id: channel.id, content: `hi ${customEmojiText(emoji)}` });
  const message_id = member.last('new_message').message.id;
  const react = async (c: Member, text: string) => {
    c.clear();
    await c.send('toggle_message_reaction', { channel_id: channel.id, message_id, emoji: text });
    return c.last('message_reaction_toggled')?.reactions;
  };
  const stored = `<:wave:${emoji.id}>`;
  // The name of the payload does not matter, so nobody can put words into it.
  assert.deepEqual(await react(member, `<a:insult:${emoji.id}>`), [{ emoji: stored, count: 1, user_ids: [member.id] }]);
  await helper.send('update_expression', { id: emoji.id, name: 'hello' });
  assert.equal((await react(helper, `<:hello:${emoji.id}>`))[0].count, 2);
  await helper.send('delete_expression', { id: emoji.id });
  assert.equal(await react(admin, stored), undefined);
  assert.match(problem(admin)!, /does not exist/);
  assert.deepEqual(await react(member, `<:hello:${emoji.id}>`), [{ emoji: stored, count: 1, user_ids: [helper.id] }]);
  for (const bad of ['<:x:>', ':wave:', '<:wave:unknown>', '<script>', `x${stored}`]) assert.equal(await react(member, bad), undefined, bad);
});

test('a sticker is a message of its own', async () => {
  const sticker = await create(helper, 'sticker', 'Happy cat', png(300, 300), { emoji: '🐱' });
  const emoji = await create(helper, 'emoji', 'no_sticker', png());
  const channel = await s.channel();
  const deny = (permission: string) => s.models.setPermissionOverride({
    target_type: 'channel', target_id: channel.id, subject_type: 'member', subject_id: member.id, allow: [], deny: [permission] } as any);
  const send = async (more = {}) => {
    member.clear();
    await member.send('send_sticker', { channel_id: channel.id, sticker_id: sticker.id, ...more });
    return member.last('new_message')?.message;
  };

  await deny('attach_files');
  const message = await send();
  assert.equal(message.content, 'Sticker: Happy cat');
  assert.deepEqual(message.sticker, { id: sticker.id, name: 'Happy cat' });
  const reply = await send({ reply_to_message_id: message.id });
  assert.equal(reply.reply_to_message.content, 'Sticker: Happy cat');

  for (const more of [{ sticker_id: 'unknown' }, { sticker_id: emoji.id }, { sticker_id: null }, { reply_to_message_id: 'unknown' }, { reply_to_message_id: 5 }, { channel_id: 'unknown' }, { channel_id: null }]) {
    assert.equal(await send(more), undefined, JSON.stringify(more));
    assert.ok(problem(member));
  }
  member.clear();
  await member.send('edit_message', { channel_id: channel.id, message_id: message.id, content: 'other' });
  assert.match(problem(member)!, /cannot be edited/);

  // It outlives the sticker.
  await helper.send('update_expression', { id: sticker.id, name: 'Sad cat' });
  await helper.send('delete_expression', { id: sticker.id });
  await member.send('get_messages', { channel_id: channel.id });
  assert.deepEqual(member.last('messages_list').messages[0].sticker, { id: sticker.id, name: 'Happy cat' });
  await member.send('delete_message', { channel_id: channel.id, message_id: message.id });
  assert.deepEqual((await s.database.db.all<any>('SELECT message_id FROM message_stickers')).map(({ message_id }) => message_id), [reply.id]);

  const other = await create(helper, 'sticker', 'Other', png());
  await deny('send_messages');
  assert.equal(await send({ sticker_id: other.id }), undefined);
  assert.match(problem(member)!, /cannot write/);
  await deny('view_channel');
  assert.equal(await send({ sticker_id: other.id }), undefined);
  assert.match(problem(member)!, /not found/);
});

test('stickers wait for slowmode like every message', async () => {
  const sticker = await create(helper, 'sticker', 'Slow', png());
  const channel = await s.channel();
  await s.database.db.run('UPDATE channels SET slowmode_seconds = 600 WHERE id = ?', [channel.id]);
  (require('../src/access') as typeof import('../src/access')).invalidateAccess();
  member.clear();
  for (let i = 0; i < 2; i++) await member.send('send_sticker', { channel_id: channel.id, sticker_id: sticker.id });
  assert.equal(member.messages.filter(({ type }) => type === 'new_message').length, 1);
  assert.match(problem(member)!, /Slowmode/);
});

test('sounds play for those in the call, if the member may speak there', async () => {
  const sound = await create(helper, 'sound', 'Drum', wav(1), { volume: 50 });
  const channel = await s.channel('voice');
  const room = s.room(channel.id);
  const people = await Promise.all(['One', 'Two', 'Outside'].map((name) => s.member(name)));
  const [one, two, outside] = people as [Member, Member, Member];
  for (const c of [one, two]) await c.send('join_voice_channel', { channel_id: channel.id, voice_version: 2 });
  const play = async (c: Member, more = {}) => {
    for (const person of people) person.clear();
    await c.send('play_sound', { channel_id: channel.id, sound_id: sound.id, ...more });
    return people.map((person) => !!person.last('sound_played'));
  };

  assert.deepEqual(await play(one), [true, true, false]);
  assert.deepEqual(two.last('sound_played'), {
    channel_id: channel.id, user_id: one.id, sound: { id: sound.id, name: 'Drum', emoji: null, volume: 50, url: sound.url }
  });
  const silent = [false, false, false];
  assert.deepEqual(await play(outside), silent);
  assert.match(problem(outside)!, /Join the call/);
  for (const more of [{ sound_id: 'unknown' }, { sound_id: 1 }, { channel_id: 'unknown' }, { channel_id: null }]) assert.deepEqual(await play(one, more), silent);

  const peer = room.peers.get(one.id)!;
  peer.isServerMuted = true;
  assert.deepEqual(await play(one), silent);
  peer.isServerMuted = false;
  room.peers.get(two.id)!.isServerDeafened = true;
  assert.deepEqual(await play(one), [true, false, false]);
  room.peers.get(two.id)!.isServerDeafened = false;

  const deny = (permissions: string[]) => s.models.setPermissionOverride({
    target_type: 'channel', target_id: channel.id, subject_type: 'member', subject_id: one.id, allow: [], deny: permissions } as any);
  await deny(['use_soundboard']);
  assert.deepEqual(await play(one), silent);
  assert.match(problem(one)!, /cannot play/);
  await deny([]);

  // In a timeout, nobody makes any noise.
  await admin.send('timeout_member', { targetUserId: two.id, duration_seconds: 600 });
  assert.deepEqual(await play(two), silent);
  assert.match(problem(two)!, /cannot play|Join the call/);

  let tries = 0;
  while ((await play(one))[0] && tries < 100) tries++;
  assert.match(problem(one)!, /Wait a moment/);
});
