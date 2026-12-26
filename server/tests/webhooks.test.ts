import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

let app: TestServer;
let server: http.Server;
let base = '';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;

before(async () => {
  app = await startServer();
  const { handleWebhookRequest } = require('../src/http/webhooks') as typeof import('../src/http/webhooks');
  const { handlePictureRequest } = require('../src/http/pictures') as typeof import('../src/http/pictures');
  server = http.createServer(async (req, res) => {
    const url = URL.parse(req.url!, 'http://localhost')!;
    if (await handleWebhookRequest(req, res, url) || await handlePictureRequest(res, url.pathname)) return;
    res.writeHead(418).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server?.closeAllConnections(); server?.close(); });

type Member = Awaited<ReturnType<TestServer['member']>>;
let count = 0;
/** A new webhook, because each has a limit of its own. */
async function webhook(owner?: Member, channelId?: string) {
  const member = owner ?? await app.member(`owner-${++count}`);
  if (!owner) await app.grant(member.id, ['view_channel', 'read_message_history', 'send_messages', 'manage_webhooks']);
  const channel_id = channelId ?? (await app.channel()).id;
  await member.send('create_webhook', { channel_id, name: 'Build server' });
  const { webhook: { id }, token } = member.last('webhook_created');
  return { member, id: id as string, token: token as string, channelId: channel_id, url: `${base}/api/webhooks/${id}/${token}` };
}
const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const lastMessage = (member: Member) => member.last('new_message')?.message;

test('settings: rights, the token that is only told once, and the audit log', async () => {
  const [channel, hidden] = [await app.channel(), await app.channel()];
  const [manager, member] = [await app.member('manager'), await app.member('nobody')];
  const role = await app.grant(manager.id, ['view_channel', 'manage_webhooks']);
  await member.send('create_webhook', { channel_id: channel.id, name: 'x' });
  assert.equal(member.last('error').message, 'You cannot manage webhooks in this channel');
  await member.send('get_webhooks', { channel_id: channel.id });
  assert.equal(member.last('webhooks_list'), undefined);

  for (const payload of [undefined, null, {}, { channel_id: 5 }, { channel_id: channel.id }, { channel_id: channel.id, name: '  ' }, { channel_id: channel.id, name: 'x'.repeat(81) },
    { channel_id: channel.id, name: {} }, { channel_id: channel.id, name: 'x', avatar: 'data:image/png;base64,AAAA' }, { channel_id: channel.id, name: 'x', avatar: 'https://example.com/x.png' },
    { channel_id: (await app.channel('voice')).id, name: 'x' }]) await manager.send('create_webhook', payload);
  assert.equal(manager.last('webhook_created'), undefined);

  await manager.send('create_webhook', { channel_id: channel.id, name: ' Build\u202e server ', avatar: DATA_URL });
  const { webhook: created, token } = manager.last('webhook_created');
  assert.equal(created.name, 'Build server');
  assert.match(token, /^[\w-]{43}$/);
  assert.deepEqual(['token', 'token_hash', 'owner_id'].filter((key) => key in created), []);
  const picture = await fetch(base + created.avatar_url);
  assert.deepEqual([picture.status, picture.headers.get('content-type')], [200, 'image/png']);
  await manager.send('get_webhooks', { channel_id: channel.id });
  assert.ok(!JSON.stringify(manager.last('webhooks_list')).includes(token));
  const [stored] = await app.database.prisma.$queryRaw<{ token_hash: string }[]>`SELECT token_hash FROM webhooks WHERE id=${created.id}`;
  assert.ok(!JSON.stringify(stored).includes(token));

  await member.send('delete_webhook', { webhook_id: created.id });
  assert.equal(member.last('error').message, 'Webhook not found');
  await manager.send('update_webhook', { webhook_id: created.id, name: 'Other', avatar: null });
  assert.deepEqual([manager.last('webhook_updated').webhook.name, manager.last('webhook_updated').webhook.avatar_url], ['Other', null]);
  await manager.send('reset_webhook_token', { webhook_id: created.id });
  const next = manager.last('webhook_token').token;
  assert.equal((await post(`${base}/api/webhooks/${created.id}/${token}`, { content: 'x' })).status, 401);
  assert.equal((await post(`${base}/api/webhooks/${created.id}/${next}`, { content: 'x' })).status, 204);

  // In a channel somebody cannot see, webhooks are as unknown as the channel.
  const secret = await webhook(undefined, hidden.id);
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: hidden.id, subject_type: 'role', subject_id: role.id, allow: [], deny: ['view_channel'] });
  await manager.send('get_webhooks', { channel_id: hidden.id });
  assert.equal(manager.last('error').message, 'Channel not found');
  await manager.send('delete_webhook', { webhook_id: secret.id });
  assert.equal(manager.last('error').message, 'Webhook not found');

  await manager.send('delete_webhook', { webhook_id: created.id });
  assert.equal((await post(`${base}/api/webhooks/${created.id}/${next}`, { content: 'x' })).status, 404);
  const entries = (await app.models.getAuditEntries({}, 100)).filter(({ action, actor_id }) => action.startsWith('webhook.') && actor_id === manager.id);
  assert.deepEqual(entries.map(({ action }) => action).sort(), ['webhook.create', 'webhook.delete', 'webhook.token', 'webhook.update']);
  assert.ok(![token, next].some((text) => JSON.stringify(entries).includes(text)));
});

test('a channel has a limited number of webhooks, which go with it', async () => {
  const { member, id, channelId } = await webhook();
  for (let i = 0; i < 16; i++) await member.send('create_webhook', { channel_id: channelId, name: `n${i}` });
  assert.match(member.last('error').message, /at most 15/);
  await app.models.deleteChannel(channelId);
  assert.equal(await app.models.getWebhook(id), undefined);
});

test('a message shows the name and picture it was sent with', async () => {
  const { member, id, url, channelId } = await webhook();
  assert.equal((await post(url, { content: 'plain' })).status, 204);
  assert.deepEqual(lastMessage(member).webhook, { id, name: 'Build server', avatar_url: null });
  // The account behind all webhooks is no member.
  const visitor = await app.member('visitor');
  assert.ok(!visitor.last('member_list').members.some((user: any) => user.id === lastMessage(member).user_id));

  const answer = await post(`${url}?wait=true`, { content: '**hi** @everyone', username: 'Grafana', avatar_url: 'http://127.0.0.1/a.png', tts: true });
  assert.equal(answer.status, 200);
  const body = await answer.json() as any;
  const message = lastMessage(member);
  assert.deepEqual([body.id, body.channel_id, body.content, body.author.username, body.webhook_id, body.mention_everyone],
    [message.id, channelId, '**hi** @everyone', 'Grafana', id, false]);
  assert.equal(message.webhook.name, 'Grafana');
  // Nobody is sent to an address somebody else chose.
  assert.match(message.webhook.avatar_url, /^\/remote-pictures\/[\w-]{32}\/[\w-]+$/);
  assert.ok(!JSON.stringify(message).includes('127.0.0.1'));

  await member.send('send_message', { channel_id: channelId, content: 'thanks', reply_to_message_id: message.id });
  assert.equal(lastMessage(member).reply_origin.webhook.name, 'Grafana');
  await member.send('get_messages', { channel_id: channelId });
  assert.deepEqual(member.last('messages_list').messages.map(({ webhook: from }: any) => from?.name), ['Build server', 'Grafana', undefined]);

  const info = await (await fetch(url)).json() as any;
  assert.deepEqual([info.id, info.channel_id, info.name, info.token], [id, channelId, 'Build server', undefined]);
});

test('errors look like those of Discord', async () => {
  const { url, id, token } = await webhook();
  const status = async (answer: Promise<Response>) => { const { code } = await (await answer).json() as any; return [(await answer).status, code]; };
  assert.deepEqual(await status(post(`${base}/api/webhooks/${crypto.randomUUID()}/${token}`, {})), [404, 10015]);
  assert.deepEqual(await status(post(`${base}/api/webhooks/${id}/${'x'.repeat(43)}`, {})), [401, 50027]);
  assert.deepEqual(await status(post(url, {})), [400, 50006]);
  assert.deepEqual(await status(post(url, '{"content":')), [400, 50109]);
  assert.deepEqual(await status(post(url, '[1]')), [400, 50109]);
  assert.equal((await fetch(`${url}`, { method: 'PUT' })).status, 405);
  assert.equal((await post(`${base}/api/webhooks/${id}`, {})).status, 418);

  const second = await webhook();
  const answer = await post(second.url, { embeds: [{ title: 'x' }, { title: 'y'.repeat(257) }] });
  const { code, message, errors } = await answer.json() as any;
  assert.deepEqual([answer.status, code, message], [400, 50035, 'Invalid Form Body (embeds.1.title: Must be 256 or fewer in length.)']);
  assert.ok(errors.embeds[1].title._errors[0].message);
  assert.equal((await post(second.url, 'x', { 'Content-Type': 'image/png' })).status, 415);
});

test('a webhook that is used too fast has to wait', async () => {
  const { url } = await webhook();
  const answers = await Promise.all(Array.from({ length: 8 }, () => post(url, { content: 'x' })));
  const refused = answers.filter(({ status }) => status === 429);
  assert.equal(refused.length, 3);
  assert.equal(answers.filter(({ status }) => status === 204).length, 5);
  const { retry_after } = await refused[0]!.json() as any;
  assert.ok(retry_after > 0 && retry_after <= 2);
  assert.ok(Number(refused[0]!.headers.get('retry-after')) >= 1);
});

test('files come along as attachments', async () => {
  const { member, url } = await webhook();
  const form = new FormData();
  form.set('payload_json', JSON.stringify({ embeds: [{ title: 'Chart', image: { url: 'attachment://chart.png' } }] }));
  form.set('files[0]', new Blob([PNG], { type: 'image/png' }), 'chart.png');
  form.set('file2', new Blob(['é\r\n--x'], { type: 'text/plain' }), '../bäd "name".txt');
  const answer = await (await fetch(`${url}?wait=true`, { method: 'POST', body: form })).json() as any;
  assert.deepEqual(answer.attachments.map(({ size }: any) => size), [PNG.length, 7]);
  const { attachments, rich_embeds } = lastMessage(member);
  assert.equal(attachments[0].original_name, 'chart.png');
  assert.ok(!/[\\/]/.test(attachments[1].original_name));
  assert.equal(rich_embeds[0].image, 'attachment://chart.png');

  const refused = new FormData();
  refused.set('file', new Blob(['MZ']), 'virus.exe');
  assert.equal((await fetch(url, { method: 'POST', body: refused })).status, 400);
  const plain = new FormData();
  plain.set('content', 'only text');
  assert.equal((await fetch(url, { method: 'POST', body: plain })).status, 204);
  assert.equal(lastMessage(member).content, 'only text');
});

test('broken forms are refused', () => {
  const { parseMultipart, readBoundary } = require('../src/http/multipart') as typeof import('../src/http/multipart');
  const parse = (text: string) => parseMultipart(Buffer.from(text.replaceAll('\n', '\r\n')), 'B');
  const head = 'Content-Disposition: form-data; name="a"';
  assert.deepEqual(parse(`--B\n${head}\n\nx\n--B--\n`).map(({ name, data }) => [name, data.toString()]), [['a', 'x']]);
  assert.deepEqual(parse(`ignored\n--B  \n${head}; filename="b\\"c%22.txt"\n\n\n--B--`).map(({ fileName, data }) => [fileName, data.length]), [['b"c".txt', 0]]);
  for (const text of ['', 'x', '--B', '--B\n', `--B\n${head}\n\nx`, `--B\n${head}\n\nx\n--B`, `--B\n${head}\n\nx\n--Bx`, '--B\nContent-Type: a/b\n\nx\n--B--', `--B\n${head}`,
    `--B\nX: ${'y'.repeat(9000)}\n${head}\n\nx\n--B--`, `${`--B\n${head}\n\nx\n`.repeat(40)}--B--`]) assert.throws(() => parse(text), /Broken multipart form/, text.slice(0, 60));
  assert.equal(readBoundary('multipart/form-data; boundary="a b"'), 'a b');
  assert.equal(readBoundary('multipart/form-data'), null);
  assert.equal(readBoundary('application/json; boundary=x'), null);
});

test('huge and slow bodies end early', async () => {
  const { url } = await webhook();
  assert.equal((await post(url, { content: 'x'.repeat(1024 * 1024) })).status, 413);
  assert.equal((await post(url, { content: 'x'.repeat(5000) })).status, 400);
  // Without a length, the size is only known while it arrives.
  const path = new URL(url).pathname;
  const socket = net.connect(Number(new URL(url).port), '127.0.0.1');
  socket.on('error', () => {});
  let answer = '';
  socket.on('data', (data) => { answer += data; });
  socket.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`);
  const chunk = `10000\r\n${'x'.repeat(0x10000)}\r\n`;
  for (let i = 0; i < 20; i++) socket.write(chunk);
  while (!answer.includes('\r\n\r\n')) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.match(answer, /^HTTP\/1\.1 413 /);
  socket.destroy();

  const { readBody } = require('../src/http/body') as typeof import('../src/http/body');
  const { PassThrough } = require('node:stream') as typeof import('node:stream');
  const slow = Object.assign(new PassThrough(), { headers: {} });
  slow.write('x');
  await assert.rejects(readBody(slow as any, 100, 20), { status: 408 });
  const broken = Object.assign(new PassThrough(), { headers: {} });
  const reading = readBody(broken as any, 100, 60_000);
  broken.destroy();
  await assert.rejects(reading, { status: 400 });
});

test('embeds are checked, stored and found by the search', async () => {
  const { readEmbeds } = require('../src/messages/richEmbeds') as typeof import('../src/messages/richEmbeds');
  const bad: [unknown, RegExp][] = [
    [{}, /list/], [[1], /object/], [[{}], /some content/], [Array(11).fill({ title: 'x' }), /10 or fewer/], [[{ title: 'x', url: 'javascript:alert(1)' }], /embeds\.0\.url/],
    [[{ title: 'x', image: { url: 'file:///etc/passwd' } }], /image\.url/], [[{ title: 'x', thumbnail: { url: 'data:image/png;base64,AA' } }], /thumbnail\.url/],
    [[{ title: 'x', color: 0x1000000 }], /color/], [[{ title: 'x', color: -1 }], /color/], [[{ title: 'x', timestamp: 'soon' }], /timestamp/], [[{ title: {} }], /title/],
    [[{ fields: Array(26).fill({ name: 'a', value: 'b' }) }], /25 or fewer/], [[{ fields: [{ name: 'a' }] }], /fields\.0\.value/], [[{ description: 'x'.repeat(4097) }], /4096/],
    [Array(3).fill({ description: 'x'.repeat(2100) }), /6000 or fewer/], [[{ title: 'x', author: [] }], /author/]
  ];
  for (const [value, reason] of bad) assert.throws(() => readEmbeds(value), reason, JSON.stringify(value).slice(0, 80));
  assert.deepEqual(readEmbeds(undefined), []);
  assert.equal(readEmbeds([{ title: 5, color: '#ff0000', timestamp: '2026-01-02T03:04:05' }])[0]!.timestamp, '2026-01-02T03:04:05.000Z');

  const { member, url, channelId } = await webhook();
  const embed = {
    title: 'Deployment finished', url: 'https://example.com/run', description: 'All **zebrafish** tests passed', color: 0x2ea043, timestamp: '2026-01-02T03:04:05Z',
    author: { name: 'CI', icon_url: 'https://example.com/ci.png' }, fields: [{ name: 'Branch', value: 'quagmire', inline: true }],
    image: { url: 'https://example.com/x.png' }, footer: { text: 'by the robot' }
  };
  assert.equal((await post(url, { embeds: [embed] })).status, 204);
  const { id, rich_embeds: [shown] } = lastMessage(member);
  assert.deepEqual([shown.title, shown.url, shown.color, shown.fields], [embed.title, embed.url, embed.color, embed.fields]);
  for (const address of [shown.image, shown.author.icon]) assert.match(address, /^\/remote-pictures\//);

  const search = async (query: string) => {
    await member.send('search_messages', { request_id: 's', query, channel_id: channelId });
    return member.last('search_results')?.messages.map((message: any) => message.id) ?? member.last('error');
  };
  assert.deepEqual(await search('zebrafish'), [id]);
  assert.deepEqual(await search('quagmire'), [id]);
  await app.database.prisma.$executeRaw`UPDATE messages SET content='walrus' WHERE id=${id}`;
  assert.deepEqual([await search('walrus'), await search('zebrafish')], [[id], [id]]);
  await app.models.deleteMessageById(id);
  assert.deepEqual(await search('zebrafish'), []);
  for (const table of ['message_embeds', 'message_origins']) {
    assert.equal((await app.database.prisma.$queryRawUnsafe<unknown[]>(`SELECT * FROM ${table} WHERE message_id='${id}'`)).length, 0);
  }
});

test('mentions: everyone only if the program asks and the owner may', async () => {
  const { member, id, url, channelId } = await webhook();
  const reader = await app.member('mentioned');
  const role = await app.models.createServerRole({ serverId: app.serverId, name: 'readers', color: null, permissions: [] });
  await app.models.setRoleMentionable(role.id, true);
  const mentions = async (body: object) => {
    assert.equal((await post(url, body)).status, 204);
    const { users, roles, everyone } = lastMessage(member).mentions;
    return [users.length, roles.length, everyone];
  };
  const content = `@everyone <@${reader.id}> <@&${role.id}>`;
  assert.deepEqual(await mentions({ content }), [1, 1, false]);
  assert.deepEqual(await mentions({ content, allowed_mentions: { parse: [] } }), [0, 0, false]);
  // The owner has no right to mention everyone.
  assert.deepEqual(await mentions({ content, allowed_mentions: { parse: ['everyone'], users: [reader.id] } }), [1, 0, false]);
  await app.grant(member.id, ['view_channel', 'read_message_history', 'manage_webhooks', 'mention_everyone']);
  assert.deepEqual(await mentions({ content }), [1, 1, false]);
  assert.deepEqual(await mentions({ content, allowed_mentions: { parse: ['everyone'] } }), [0, 0, true]);

  const other = await webhook(member, channelId);
  assert.notEqual(other.id, id);
  assert.equal((await post(other.url, { content, allowed_mentions: 'all' })).status, 400);
});

test('the forms of Slack and GitHub', async () => {
  const { member, url } = await webhook();
  const slack = await post(`${url}/slack`, { text: 'See <https://example.com|the *page*> &amp; <!channel>', username: 'Nagios', attachments: [{ color: 'danger', title: 'Down', text: 'db' }] });
  assert.deepEqual([slack.status, await slack.text()], [200, 'ok']);
  assert.deepEqual([lastMessage(member).content, lastMessage(member).webhook.name, lastMessage(member).rich_embeds[0].color, lastMessage(member).mentions.everyone],
    ['See [the *page*](https://example.com) & @everyone', 'Nagios', 0xe01e5a, false]);
  const form = await fetch(`${url}/slack`, { method: 'POST', body: new URLSearchParams({ payload: JSON.stringify({ text: 'form' }) }) });
  assert.equal(form.status, 200);

  const push = {
    ref: 'refs/heads/main', compare: 'https://github.com/a/b/compare/1', repository: { full_name: 'a/b' }, sender: { login: 'octo', html_url: 'https://github.com/octo', avatar_url: 'https://avatars.example/1' },
    commits: [{ id: '0123456789', url: 'https://github.com/a/b/commit/0', message: 'Fix <@someone> *it*\n\nmore', author: { name: 'Octo' } }]
  };
  assert.equal((await post(`${url}/github`, push, { 'X-GitHub-Event': 'push' })).status, 204);
  const { webhook: from, rich_embeds: [embed] } = lastMessage(member);
  assert.deepEqual([from.name, embed.title, embed.author.name], ['GitHub', '[a/b:main] 1 new commit', 'octo']);
  assert.match(embed.description, /^\[0123456\]\(https:\/\/github\.com\/a\/b\/commit\/0\) Fix \\<\\@someone\\> \\\*it\\\* – Octo$/);
  member.clear();
  assert.equal((await post(`${url}/github`, { zen: 'x' }, { 'X-GitHub-Event': 'star' })).status, 204);
  assert.equal(lastMessage(member), undefined);
});

test('pictures of others are only loaded by the server, and never from inside its network', async () => {
  const { isPublicAddress, fetchPicture, getRemotePicture } = require('../src/remotePictures') as typeof import('../src/remotePictures');
  for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1',
    'fd00::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '2002:7f00:1::', '2001:0:1::', '64:ff9b::7f00:1', 'ff02::1', 'localhost', '']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(address), true, address);

  let hits = 0;
  const files = http.createServer((req, res) => {
    hits++;
    if (req.url === '/redirect') return void res.writeHead(302, { Location: 'http://127.0.0.1/inside.png' }).end();
    if (req.url === '/html') return void res.writeHead(200, { 'Content-Type': 'image/png' }).end('<script>alert(1)</script>');
    if (req.url === '/huge') return void res.writeHead(200, { 'Content-Length': 1e9 }).end(PNG);
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(PNG);
  });
  await new Promise<void>((resolve) => files.listen(0, '127.0.0.1', resolve));
  const own = `http://127.0.0.1:${(files.address() as AddressInfo).port}`;
  const name = `http://localhost:${(files.address() as AddressInfo).port}`;
  try {
    await assert.rejects(fetchPicture(`${own}/a.png`));
    await assert.rejects(fetchPicture('http://localhost/a.png'), /not on the internet/);
    await assert.rejects(fetchPicture('http://127.0.0.1/a.png'), /not on the internet/);
    await assert.rejects(fetchPicture('http://[::ffff:127.0.0.1]/a.png'), /not on the internet/);
    await assert.rejects(fetchPicture('http://user:pw@example.com/a.png'), /Not a web address/);
    assert.equal(hits, 0);
    const open = { isAllowed: () => true, anyPort: true };
    assert.deepEqual(await fetchPicture(`${own}/a.png`, open), { data: PNG, type: 'image/png' });
    assert.equal((await fetchPicture(`${name}/a.png`, open)).type, 'image/png');
    await assert.rejects(fetchPicture(`${own}/html`, open), /Not a picture/);
    await assert.rejects(fetchPicture(`${own}/huge`, open), /Too large/);
    // Every step of a redirect is checked again.
    let checks = 0;
    await assert.rejects(fetchPicture(`${own}/redirect`, { isAllowed: () => checks++ === 0, anyPort: true }), /not on the internet/);
    assert.equal(checks, 2);

    let loads = 0;
    const load = async () => { loads++; return { data: PNG, type: 'image/png' as const }; };
    const address = 'https://example.com/once.png';
    const found = await Promise.all([getRemotePicture(address, load), getRemotePicture(address, load)]);
    assert.equal(await getRemotePicture(address, load), found[0]);
    assert.equal(loads, 1);
    assert.ok(readFileSync(found[0]!).equals(PNG));
    const failing = async () => { loads++; throw new Error('gone'); };
    assert.deepEqual([await getRemotePicture('https://example.com/gone', failing), await getRemotePicture('https://example.com/gone', failing), loads], [null, null, 2]);

    const { pictureUrl } = require('../src/pictures') as typeof import('../src/pictures');
    const answer = await fetch(base + pictureUrl(address));
    assert.deepEqual([answer.status, answer.headers.get('content-type'), answer.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
    // Nobody can make the server load something that it did not sign.
    const forged = pictureUrl(address).replace(/[\w-]+$/, Buffer.from('https://example.com/other.png').toString('base64url'));
    assert.equal((await fetch(base + forged)).status, 404);
    assert.ok(existsSync(join(app.directory, 'remote-pictures')));
  } finally {
    files.closeAllConnections();
    files.close();
  }
});
