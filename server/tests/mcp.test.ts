import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

type Member = Awaited<ReturnType<TestServer['member']>>;
let app: TestServer;
let admin: Member;
let server: http.Server;
let base = '';

before(async () => {
  app = await startServer();
  admin = await app.member('admin');
  await app.makeAdmin(admin.id);
  const { handleMcpRequest } = require('../src/http/mcp') as typeof import('../src/http/mcp');
  server = http.createServer(async (req, res) => {
    if (!await handleMcpRequest(req, res, URL.parse(req.url!, 'http://localhost')!)) res.writeHead(418).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`;
});
after(() => { server?.closeAllConnections(); server?.close(); });

const MODERN = '2026-07-28';
const LEGACY = '2025-11-25';
const META = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} };

async function newBot(name: string, permissions: string[] = []) {
  const role = await app.models.createServerRole({ serverId: app.serverId, name: `${name} role`, color: null, permissions });
  await admin.send('create_bot', { name, role_ids: [role.id] });
  const { bot, token } = admin.last('bot_created');
  return { id: bot.id as string, token: token as string, roleId: role.id };
}
const post = (body: unknown, headers: Record<string, string> = {}) => fetch(base, {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }
});
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
let ids = 0;
/** A request the way a current client sends it. */
async function request(token: string, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const response = await post({ jsonrpc: '2.0', id: ++ids, method, params: { _meta: META, ...params } }, {
    ...bearer(token), 'MCP-Protocol-Version': MODERN, 'Mcp-Method': method, ...(method === 'tools/call' ? { 'Mcp-Name': String(params.name) } : {}), ...headers
  });
  return { status: response.status, body: await response.json() as any };
}
async function use(token: string, name: string, input?: Record<string, unknown>) {
  const { status, body } = await request(token, 'tools/call', { name, ...(input ? { arguments: input } : {}) });
  assert.equal(status, 200, JSON.stringify(body));
  const [{ type, text }] = body.result.content;
  assert.equal(type, 'text');
  return { failed: body.result.isError === true, text: text as string, data: body.result.isError ? null : JSON.parse(text) };
}
const succeed = async (token: string, name: string, input?: Record<string, unknown>) => {
  const { failed, text, data } = await use(token, name, input);
  assert.ok(!failed, `${name}: ${text}`);
  return data;
};
const fail = async (token: string, name: string, input?: Record<string, unknown>) => {
  const { failed, text } = await use(token, name, input);
  assert.ok(failed, `${name} should fail: ${text}`);
  return text;
};

test('only bots with a working token get in, and websites do not', async () => {
  const { id, token } = await newBot('Doorman');
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  assert.equal((await fetch(base.replace('/mcp', '/mcpx'))).status, 418);
  for (const method of ['GET', 'DELETE', 'OPTIONS']) {
    const response = await fetch(base, { method, headers: bearer(token) });
    assert.deepEqual([response.status, response.headers.get('allow'), response.headers.get('access-control-allow-origin')], [405, 'POST', null], method);
  }
  for (const headers of [{}, { Authorization: 'Basic x' }, { Authorization: token }, bearer('wrong'), bearer(`${token}x`)] as Record<string, string>[]) {
    const response = await post(list, headers);
    assert.deepEqual([response.status, response.headers.get('www-authenticate')], [401, 'Bearer']);
    assert.ok(!(await response.text()).includes(token));
  }
  assert.equal((await post(list, { ...bearer(token), Origin: 'https://evil.example' })).status, 403);
  assert.equal((await request(token, 'tools/list')).status, 200);

  // It is noted, but the bot is not online because of it.
  assert.ok((await app.models.getBot(id))!.last_used_at);
  assert.ok(!app.connectionManager.isUserConnected(id));
  await admin.send('reset_bot_token', { bot_id: id });
  assert.equal((await request(token, 'tools/list')).status, 401);
  const next = admin.last('bot_token').token;
  assert.equal((await request(next, 'tools/list')).status, 200);
  await admin.send('delete_bot', { bot_id: id });
  assert.equal((await request(next, 'tools/list')).status, 401);
});

test('the current protocol: every request says what it is', async () => {
  const { token } = await newBot('Modern');
  const found = await request(token, 'server/discover');
  assert.deepEqual([found.status, found.body.result.resultType, found.body.result.supportedVersions[0], found.body.result.capabilities], [200, 'complete', MODERN, { tools: {} }]);
  assert.match(found.body.result.instructions, /"Modern"/);
  assert.equal(found.body.result._meta['io.modelcontextprotocol/serverInfo'].name, 'roguecord');

  const { body: { result } } = await request(token, 'tools/list');
  assert.ok(result.ttlMs >= 0 && result.cacheScope === 'private' && result.resultType === 'complete');
  for (const tool of result.tools) {
    assert.deepEqual(Object.keys(tool).sort(), ['annotations', 'description', 'inputSchema', 'name', 'title']);
    assert.ok((tool.inputSchema.required ?? []).every((name: string) => name in tool.inputSchema.properties), tool.name);
  }
  assert.equal(new Set(result.tools.map((tool: any) => tool.name)).size, result.tools.length);

  const wrong = async (expected: [number, number], params: Record<string, unknown>, headers: Record<string, string>, method = 'tools/list') => {
    const { status, body } = await request(token, method, params, headers);
    assert.deepEqual([status, body.error?.code], expected, JSON.stringify([params, headers]));
    return body.error;
  };
  await wrong([400, -32020], {}, { 'Mcp-Method': 'tools/call' });
  await wrong([400, -32020], { name: 'list_channels' }, { 'Mcp-Name': 'list_members' }, 'tools/call');
  await wrong([400, -32020], { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } }, {});
  await wrong([400, -32602], { _meta: undefined }, {});
  await wrong([400, -32602], { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } }, {});
  const unsupported = await wrong([400, -32022], { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } }, { 'MCP-Protocol-Version': '2030-01-01' });
  assert.deepEqual([unsupported.data.requested, unsupported.data.supported.includes(MODERN)], ['2030-01-01', true]);
  await wrong([404, -32601], {}, {}, 'ping');
  await wrong([404, -32601], {}, {}, 'resources/list');
  await wrong([200, -32602], { name: 'nothing' }, {}, 'tools/call');
  await wrong([200, -32602], { name: 'list_channels', arguments: [] }, {}, 'tools/call');
  // A name can arrive encoded.
  const encoded = `=?base64?${Buffer.from('list_channels').toString('base64')}?=`;
  assert.ok((await request(token, 'tools/call', { name: 'list_channels' }, { 'Mcp-Name': encoded })).body.result);
  const bare = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, bearer(token));
  assert.deepEqual([bare.status, (await bare.json() as any).error.code], [400, -32020]);
});

test('older clients begin with initialize', async () => {
  const { token } = await newBot('Legacy');
  const send = (method: string, params?: object, headers: Record<string, string> = { 'MCP-Protocol-Version': LEGACY }) =>
    post({ jsonrpc: '2.0', id: 'a', method, params }, { ...bearer(token), ...headers });
  for (const [wanted, given] of [[LEGACY, LEGACY], ['2025-06-18', '2025-06-18'], ['2024-11-05', LEGACY], [undefined, LEGACY]]) {
    const response = await send('initialize', { protocolVersion: wanted, capabilities: {}, clientInfo: { name: 'x', version: '1' } }, {});
    assert.equal(response.headers.get('mcp-session-id'), null);
    const { id, result } = await response.json() as any;
    assert.deepEqual([id, result.protocolVersion, result.serverInfo.name, 'resultType' in result], ['a', given, 'roguecord', false]);
  }
  const noted = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { ...bearer(token), 'MCP-Protocol-Version': LEGACY });
  assert.deepEqual([noted.status, await noted.text()], [202, '']);
  assert.deepEqual((await (await send('ping')).json() as any).result, {});
  assert.ok((await (await send('tools/list')).json() as any).result.tools.length);
  assert.ok((await (await send('tools/call', { name: 'list_channels' })).json() as any).result.content[0].text.includes('general'));
  const unknown = await send('resources/list');
  assert.deepEqual([unknown.status, (await unknown.json() as any).error.code], [200, -32601]);
});

test('bodies that are nonsense or too large', async () => {
  const { token } = await newBot('Fuzz');
  const headers = { ...bearer(token), 'MCP-Protocol-Version': LEGACY };
  for (const [body, code] of [['', -32700], ['{', -32700], ['null', -32600], ['[]', -32600], ['5', -32600], [{}, -32600], [{ jsonrpc: '2.0', id: 1 }, -32600],
    [{ jsonrpc: '1.0', id: 1, method: 'ping' }, -32600], [{ jsonrpc: '2.0', id: null, method: 'ping' }, -32600], [{ jsonrpc: '2.0', id: 1.5, method: 'ping' }, -32600],
    [{ jsonrpc: '2.0', id: 1, method: 'ping', params: [] }, -32602], [{ jsonrpc: '2.0', id: 1, result: {} }, -32600]] as const) {
    const response = await post(body, headers);
    assert.deepEqual([response.status, (await response.json() as any).error.code], [400, code], JSON.stringify(body));
  }
  assert.equal((await post('x'.repeat(300 * 1024), headers)).status, 413);
  for (const [name, input, expected] of [
    ['send_message', {}, /"channel_id" is missing/], ['send_message', { channel_id: 5, content: 'x' }, /"channel_id" must be a text/],
    ['send_message', { channel_id: 'x', content: '' }, /must not be empty/], ['send_message', { channel_id: 'x', content: 'x'.repeat(4001) }, /at most 4000/],
    ['list_channels', { extra: 1 }, /no argument "extra"/], ['list_channels', JSON.parse('{"__proto__": 1}'), /no argument/], ['search_messages', {}, /Enter something/],
    ['search_messages', { has: ['poll'] }, /must be a list/], ['search_messages', { query: 'x', after: 'yesterday' }, /Invalid search/],
    ['set_reaction', { channel_id: 'x', message_id: 'x', emoji: '👍', active: 'yes' }, /true or false/],
    ['read_messages', { channel_id: 'x', before: 'a', after: 'b' }, /only one/]
  ] as Array<[string, Record<string, unknown>, RegExp]>) assert.match(await fail(token, name, input), expected);
});

test('an assistant reads and writes like the bot, and everybody sees it', async () => {
  const { id, token } = await newBot('Helper', ['view_channel', 'read_message_history', 'send_messages', 'add_reactions', 'create_threads', 'send_messages_in_threads']);
  const member = await app.member('Mia');
  await member.send('get_channels', { threads: true });
  const channel = await app.channel();
  const { server: title, you, channels } = await succeed(token, 'list_channels');
  assert.ok(title);
  assert.equal(you, id);
  assert.deepEqual([channels.find((entry: any) => entry.id === channel.id)].map(({ type, can_write }: any) => [type, can_write]), [['text', true]]);

  await member.send('send_message', { channel_id: channel.id, content: 'What is the plan?' });
  const question = member.last('new_message').message;
  const { message_id } = await succeed(token, 'send_message', { channel_id: channel.id, content: 'We **meet** at 8', reply_to_message_id: question.id });
  const seen = member.last('new_message').message;
  assert.deepEqual([seen.id, seen.user_id, !!seen.user.is_bot, seen.reply_to_message.id], [message_id, id, true, question.id]);
  await succeed(token, 'edit_message', { channel_id: channel.id, message_id, content: 'We meet at 9' });
  assert.equal(member.last('message_updated').message.content, 'We meet at 9');

  for (const active of [true, true]) await succeed(token, 'set_reaction', { channel_id: channel.id, message_id: question.id, emoji: '👍', active });
  const page = await succeed(token, 'read_messages', { channel_id: channel.id });
  assert.deepEqual(page.messages.map(({ author, content, reply_to, edited, reactions }: any) => [author.name, !!author.bot, content, reply_to, !!edited, reactions]), [
    ['Mia', false, 'What is the plan?', undefined, false, [{ emoji: '👍', count: 1 }]], ['Helper', true, 'We meet at 9', question.id, true, undefined]]);
  assert.match(page.messages[0].time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(page.older, undefined);
  await succeed(token, 'set_reaction', { channel_id: channel.id, message_id: question.id, emoji: '👍', active: false });
  assert.deepEqual(member.last('message_reactions_updated').reactions, []);

  // Asking again later, and going back.
  const later = await succeed(token, 'read_messages', { channel_id: channel.id, after: page.newer });
  assert.deepEqual([later.messages, later.newer], [[], page.newer]);
  for (let i = 0; i < 30; i++) await app.models.createMessage(channel.id, member.id, `more ${i}`);
  const fresh = await succeed(token, 'read_messages', { channel_id: channel.id });
  assert.deepEqual([fresh.messages.length, fresh.messages.at(-1).content], [25, 'more 29']);
  const older = await succeed(token, 'read_messages', { channel_id: channel.id, before: fresh.older });
  assert.deepEqual([older.messages[0].content, older.messages.at(-1).content, older.older], ['What is the plan?', 'more 4', undefined]);
  assert.ok((await succeed(token, 'read_messages', { channel_id: channel.id, around_message_id: question.id })).messages.some((message: any) => message.id === question.id));
  assert.match(await fail(token, 'read_messages', { channel_id: channel.id, before: 'nonsense' }), /earlier answer/);

  const { messages: [hit, ...rest] } = await succeed(token, 'search_messages', { query: 'plan', channel_id: channel.id });
  assert.deepEqual([hit.id, hit.channel_id, hit.channel, rest.length], [question.id, channel.id, channel.name, 0]);

  const { thread_id } = await succeed(token, 'create_thread', { channel_id: channel.id, name: 'Details', message_id: question.id, content: 'First' });
  await succeed(token, 'send_message', { channel_id: thread_id, content: 'Second' });
  assert.equal(member.last('new_message').message.content, 'Second');
  assert.deepEqual((await succeed(token, 'read_messages', { channel_id: thread_id })).messages.map(({ content }: any) => content), ['First', 'Second']);
  const { threads } = await succeed(token, 'list_threads', { channel_id: channel.id });
  assert.deepEqual(threads.map(({ id: key, name, messages }: any) => [key, name, messages]), [[thread_id, 'Details', 2]]);

  await succeed(token, 'delete_message', { channel_id: channel.id, message_id });
  assert.equal(member.last('message_deleted').message_id, message_id);
  assert.match(await fail(token, 'delete_message', { channel_id: channel.id, message_id: question.id }), /Insufficient permissions/);
  assert.match(await fail(token, 'edit_message', { channel_id: channel.id, message_id: question.id, content: 'x' }), /only edit your own/);

  const forum = await app.channel('forum');
  await admin.send('update_forum', { channel_id: forum.id, tags: [{ name: 'Idea' }], tag_required: true });
  assert.match(await fail(token, 'read_messages', { channel_id: forum.id }), /list_threads/);
  assert.match(await fail(token, 'create_thread', { channel_id: forum.id, name: 'Post', content: 'x' }), /tag/);
  assert.match(await fail(token, 'create_thread', { channel_id: forum.id, name: 'Post', content: 'x', tag: 'Bug' }), /no such tag/);
  assert.ok((await succeed(token, 'create_thread', { channel_id: forum.id, name: 'Post', content: 'x', tag: 'idea' })).thread_id);
});

test('what the bot may not see does not exist for the assistant', async () => {
  const { id, token } = await newBot('Curious', ['view_channel', 'send_messages']);
  const [hidden, blind, quiet] = [await app.channel(), await app.channel(), await app.channel()];
  const member = await app.member('Secretive');
  for (const { id: channel_id } of [hidden, blind, quiet]) await member.send('send_message', { channel_id, content: 'treasure' });
  const messageId = member.last('new_message').message.id;
  const deny = (channelId: string, permission: 'view_channel' | 'read_message_history' | 'send_messages') => app.models.setPermissionOverride(
    { target_type: 'channel', target_id: channelId, subject_type: 'member', subject_id: id, allow: [], deny: [permission] });
  await deny(hidden.id, 'view_channel');
  await deny(blind.id, 'read_message_history');
  await deny(quiet.id, 'send_messages');

  const { channels } = await succeed(token, 'list_channels');
  assert.ok(!JSON.stringify(channels).includes(hidden.id));
  assert.equal(channels.find((entry: any) => entry.id === quiet.id).can_write, false);
  for (const [name, more] of [['read_messages', {}], ['list_threads', {}], ['send_message', { content: 'x' }], ['create_thread', { name: 'x' }], ['delete_message', { message_id: messageId }]] as const) {
    assert.match(await fail(token, name, { channel_id: hidden.id, ...more }), /not found/i, name);
  }
  assert.match(await fail(token, 'read_messages', { channel_id: blind.id }), /cannot read/);
  assert.match(await fail(token, 'send_message', { channel_id: quiet.id, content: 'x' }), /cannot write/);
  const { messages } = await succeed(token, 'search_messages', { query: 'treasure' });
  assert.deepEqual(messages.map((message: any) => message.channel_id), [quiet.id]);
});

test('members: no addresses or keys, and who hides stays hidden', async () => {
  const { token } = await newBot('Counter');
  const ghost = await app.member('Ghostly', '198.51.100.77');
  await ghost.send('update_presence_status', { presence_status: 'invisible' });
  await app.models.updateUserPresenceStatus(ghost.id, 'invisible');
  const { total, members } = await succeed(token, 'list_members', { name: 'GHOST' });
  assert.deepEqual([total, members], [1, [{ id: ghost.id, name: 'Ghostly', status: 'offline' }]]);
  const all = JSON.stringify(await succeed(token, 'list_members'));
  for (const secret of ['198.51.100', 'ml-dsa', 'public_key', 'token', 'System']) assert.ok(!all.includes(secret), secret);
  assert.ok(all.includes('"admin"'));
});

test('open access: off at first, then only what a new member sees, and only reading', async () => {
  const guest = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    post({ jsonrpc: '2.0', id: 1, method, params }, { 'MCP-Protocol-Version': LEGACY, ...headers });
  const read = async (name: string, input: Record<string, unknown> = {}) => {
    const { result, error } = await (await guest('tools/call', { name, arguments: input })).json() as any;
    return error ? error.message : result.isError ? result.content[0].text : JSON.parse(result.content[0].text);
  };
  assert.equal((await guest('tools/list')).status, 401);

  const [manager, member] = [await app.member('opener'), await app.member('writer')];
  const { token, connection } = await (async () => {
    const bot = await newBot('Opener', ['manage_server_settings', 'view_channel', 'read_message_history']);
    const signedIn = app.connect('198.51.100.90');
    await signedIn.send('auth:bot', { token: bot.token });
    return { ...bot, connection: signedIn };
  })();
  await member.send('get_assistant_settings', {});
  await member.send('update_assistant_settings', { open: true });
  assert.equal(member.last('assistant_settings'), undefined);
  // A stolen token must not open the server for good.
  await connection.send('update_assistant_settings', { open: true });
  assert.equal((await guest('tools/list')).status, 401);

  const [open, closed, staff] = [await app.channel(), await app.channel(), await app.channel()];
  for (const [channel, permission] of [[closed, 'read_message_history'], [staff, 'view_channel']] as const) {
    const everybody = (await app.models.getServerRoles(app.serverId)).find(({ key }) => key === 'all_users')!;
    await app.models.setPermissionOverride({ target_type: 'channel', target_id: channel.id, subject_type: 'role', subject_id: everybody.id, allow: [], deny: [permission] });
  }
  for (const { id } of [open, closed, staff]) await app.models.createMessage(id, member.id, 'pineapple');
  await app.grant(manager.id, ['manage_server_settings']);
  await manager.send('update_assistant_settings', { open: 'yes' });
  assert.equal(manager.last('error').message, 'Invalid settings');
  await manager.send('update_assistant_settings', { open: true });
  const settings = manager.last('assistant_settings');
  const offered = settings.channels.map(({ id }: any) => id);
  assert.deepEqual([settings.open, offered.includes(open.id), offered.includes(closed.id), offered.includes(staff.id)], [true, true, false, false]);
  const [entry] = await app.models.getAuditEntries({ action: 'server.assistants' }, 5);
  assert.equal(entry!.action, 'server.assistants');

  const { result: { tools } } = await (await guest('tools/list')).json() as any;
  assert.deepEqual(tools.map(({ name }: any) => name), ['list_channels', 'read_messages', 'search_messages', 'list_threads']);
  assert.ok(tools.every(({ annotations }: any) => annotations.readOnlyHint));
  const seen = await read('list_channels');
  assert.ok(!('you' in seen) && seen.channels.some(({ id }: any) => id === open.id) && !JSON.stringify(seen).includes(staff.id) && !JSON.stringify(seen).includes('can_write'));
  assert.deepEqual((await read('read_messages', { channel_id: open.id })).messages.map(({ author, content }: any) => [author.name, content]), [['writer', 'pineapple']]);
  assert.match(await read('read_messages', { channel_id: closed.id }), /cannot read/);
  assert.match(await read('read_messages', { channel_id: staff.id }), /not found/);
  assert.deepEqual((await read('search_messages', { query: 'pineapple' })).messages.map(({ channel_id }: any) => channel_id), [open.id]);
  assert.deepEqual((await read('list_threads', { channel_id: open.id })).threads, []);
  for (const name of ['send_message', 'edit_message', 'delete_message', 'set_reaction', 'create_thread', 'list_members']) {
    assert.match(await read(name, { channel_id: open.id, content: 'x' }), /Unknown tool/, name);
  }
  // Websites stay out, and a wrong token is not quietly a guest.
  assert.equal((await guest('tools/list', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await guest('tools/list', {}, bearer('wrong'))).status, 401);
  assert.equal((await guest('tools/list', {}, { Authorization: 'nonsense' })).status, 401);
  assert.equal((await request(token, 'tools/list')).body.result.tools.length, 10);

  let status = 200;
  for (let i = 0; i < 70 && status === 200; i++) status = (await guest('ping')).status;
  assert.equal(status, 429);
  assert.equal((await request(token, 'tools/list')).status, 200);
  await manager.send('update_assistant_settings', { open: false });
  assert.equal((await guest('tools/list')).status, 401);
});

test('limits for writing and for everything', async () => {
  const { token } = await newBot('Busy', ['view_channel', 'send_messages', 'bypass_slowmode']);
  const channel = await app.channel();
  for (let i = 0; i < 30; i++) await succeed(token, 'send_message', { channel_id: channel.id, content: `${i}` });
  assert.match(await fail(token, 'send_message', { channel_id: channel.id, content: 'x' }), /Wait \d+ seconds/);
  // Reading still works, for a while.
  await succeed(token, 'list_channels');
  let last = 200;
  for (let i = 0; i < 100 && last === 200; i++) last = (await request(token, 'tools/list')).status;
  assert.equal(last, 429);
});
