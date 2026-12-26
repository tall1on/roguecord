import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { WebSocketServer } from 'ws';
import { startServer, type TestServer } from './harness';

let app: TestServer;
type Member = Awaited<ReturnType<TestServer['member']>>;
let admin: Member;
before(async () => {
  app = await startServer();
  admin = await app.member('admin');
  await app.makeAdmin(admin.id);
});

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let ips = 0;
async function signIn(token: unknown, ip = `198.51.100.${++ips}`) {
  const connection = app.connect(ip);
  await connection.send('auth:bot', { token });
  return connection;
}
async function newBot(name: string, permissions?: string[], creator = admin) {
  const roles = permissions ? [(await app.models.createServerRole({ serverId: app.serverId, name: `${name} role`, color: null, permissions })).id] : [];
  await creator.send('create_bot', { name, role_ids: roles });
  const { bot, token } = creator.last('bot_created');
  return { id: bot.id as string, token: token as string, connection: await signIn(token) };
}
const deny = (channelId: string, subject: string, permission: 'view_channel' | 'send_messages') => app.models.setPermissionOverride(
  { target_type: 'channel', target_id: channelId, subject_type: 'member', subject_id: subject, allow: [], deny: [permission] });
const lastError = (connection: Pick<Member, 'last'>) => connection.last('error')?.message;

test('making bots: rights, bad input, and the hierarchy of roles', async () => {
  const [manager, member] = [await app.member('bot manager'), await app.member('member')];
  const high = await app.models.createServerRole({ serverId: app.serverId, name: 'low', color: null, permissions: ['send_messages'] });
  await app.grant(manager.id, ['manage_bots']);
  await member.send('create_bot', { name: 'x' });
  assert.equal(lastError(member), 'You cannot create bots');
  await member.send('get_bots', {});
  assert.equal(member.last('bots_list'), undefined);

  for (const payload of [undefined, {}, { name: 5 }, { name: ' ' }, { name: 'x'.repeat(33) }, { name: 'x', avatar: 'nonsense' }, { name: 'x', role_ids: 'admin' }, { name: 'x', role_ids: ['unknown'] },
    // Giving roles needs the right to do so.
    { name: 'x', role_ids: [high.id] }]) await manager.send('create_bot', payload);
  assert.equal(manager.last('bot_created'), undefined);
  await manager.send('create_bot', { name: 'Helper', avatar: PNG });
  const { bot, token } = manager.last('bot_created');
  assert.match(token, /^rcbot_[0-9a-f]{32}_[\w-]{43}$/);
  assert.deepEqual([bot.user.username, !!bot.user.is_bot, bot.owner_name, bot.online], ['Helper', true, 'bot manager', false]);
  assert.ok(bot.user.avatar_url);
  await manager.send('get_bots', {});
  assert.ok(!JSON.stringify(manager.last('bots_list')).includes(token));
  const rows = await app.database.prisma.$queryRaw`SELECT token_hash FROM bots`;
  assert.ok(!JSON.stringify(rows).includes(token.split('_')[2]));

  await manager.send('update_bot', { bot_id: bot.id, name: 'Renamed' });
  assert.equal(manager.last('bot_updated').bot.user.username, 'Renamed');
  assert.equal(member.last('user_updated').user.username, 'Renamed');
  // One with a higher role is out of reach.
  const strong = await newBot('Strong', ['kick_members']);
  for (const type of ['update_bot', 'reset_bot_token', 'delete_bot']) {
    manager.clear();
    await manager.send(type, { bot_id: strong.id, name: 'x' });
    assert.equal(lastError(manager), 'You can only change bots below your highest role', type);
    await manager.send(type, { bot_id: member.id, name: 'x' });
    assert.equal(lastError(manager), 'Bot not found', type);
  }
  // Its token would give away what only the bot may do, also in a single channel.
  const secret = await app.channel();
  await deny(secret.id, manager.id, 'view_channel');
  await manager.send('reset_bot_token', { bot_id: bot.id });
  assert.match(lastError(manager), /can do more than you/);
  await deny(secret.id, bot.id, 'view_channel');
  await manager.send('reset_bot_token', { bot_id: bot.id });
  assert.ok(manager.last('bot_token').token !== token);

  const entries = await app.models.getAuditEntries({ action: 'bot.' }, 100);
  assert.deepEqual([...new Set(entries.map(({ action }) => action))].sort(), ['bot.create', 'bot.token', 'bot.update']);
  assert.ok(![token, manager.last('bot_token').token].some((text) => JSON.stringify(entries).includes(text.split('_')[2])));
});

test('signing in with a token', async () => {
  const { id, token, connection } = await newBot('Signer');
  const { user, server, inbox } = connection.last('authenticated');
  assert.deepEqual([user.id, user.username, !!user.is_bot, inbox], [id, 'Signer', true, undefined]);
  assert.equal(server.id, app.serverId);
  assert.ok(connection.last('member_list').members.some((member: any) => member.id === id && member.is_bot));
  await connection.send('get_channels', {});
  assert.ok(connection.last('channels_list').channels.length);
  assert.ok(app.connectionManager.isUserConnected(id));

  for (const wrong of [undefined, null, 5, '', {}, 'rcbot_', token.slice(0, -1), `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`, token.replace('rcbot_', ''), `rcbot_${admin.id.replaceAll('-', '')}_${token.split('_')[2]}`]) {
    const refused = await signIn(wrong);
    assert.equal(refused.last('authenticated'), undefined);
    assert.equal(refused.client.userId ?? null, null);
  }
  // A signed-in connection stays who it is.
  const member = await app.member('stays');
  await member.send('auth:bot', { token });
  assert.equal(member.client.userId, member.id);
  assert.ok(!member.client.isBot);

  // Guessing ends soon, for this address only.
  for (let i = 0; i < 20; i++) await signIn('wrong', '203.0.113.7');
  assert.equal((await signIn(token, '203.0.113.7')).last('authenticated'), undefined);
  assert.ok((await signIn(token)).last('authenticated'));
});

test('a public key cannot belong to a bot, and people still sign in as before', async () => {
  const { id } = await newBot('No key');
  const stranger = app.connect('198.51.100.200');
  await stranger.send('auth:request', { username: 'x', publicKey: `bot:${id}` });
  assert.equal(stranger.last('auth:challenge'), undefined);
  const first = await app.member('person');
  assert.ok(!first.client.isBot);
  assert.deepEqual([!!first.last('authenticated').user.is_bot, first.last('authenticated').inbox], [false, 1]);
  const again = await app.member('person', undefined, first.pair);
  assert.equal(again.id, first.id);
});

test('bots need no invite and no password, people still do', async () => {
  const { token } = await newBot('Guest');
  await admin.send('update_join_settings', { mode: 'invite' });
  try {
    assert.ok((await signIn(token)).last('authenticated'));
    await assert.rejects(app.member('uninvited'));
  } finally {
    await admin.send('update_join_settings', { mode: 'open' });
  }
});

test('a bot has no private messages and cannot make secrets', async () => {
  const { connection } = await newBot('Curious', ['manage_bots', 'manage_webhooks', 'manage_roles']);
  const channel = await app.channel();
  for (const [type, payload] of [['dm:hello', {}], ['dm:register', {}], ['auth:request', { username: 'x', publicKey: 'x' }], ['create_bot', { name: 'x' }], ['create_webhook', { channel_id: channel.id, name: 'x' }],
    ['create_privilege_key', {}], ['get_commands', { channel_id: channel.id }], ['use_command', {}], [5, {}]] as const) {
    connection.clear();
    await connection.send(type as string, payload);
    assert.equal(lastError(connection), 'Bots cannot do that', String(type));
  }
});

test('writing, replying, editing, reacting and deleting with the rights of its roles', async () => {
  const channel = await app.channel();
  const { id, connection } = await newBot('Writer');
  const reader = await app.member('reader');
  await reader.send('send_message', { channel_id: channel.id, content: 'hello bot' });
  const asked = connection.last('new_message').message;
  assert.equal(asked.content, 'hello bot');
  await connection.send('send_message', { channel_id: channel.id, content: 'hello **person**', reply_to_message_id: asked.id, embeds: [{ title: 'Card' }], request_id: 'r1' });
  const sent = connection.last('message_sent');
  assert.deepEqual([sent.request_id, sent.channel_id], ['r1', channel.id]);
  const { message } = reader.last('new_message');
  assert.deepEqual([message.id, message.user_id, !!message.user.is_bot, message.rich_embeds[0].title, message.webhook], [sent.message_id, id, true, 'Card', undefined]);
  await reader.send('send_message', { channel_id: channel.id, content: 'reply', reply_to_message_id: message.id });
  assert.deepEqual(reader.last('new_message').message.reply_origin, { text: 'Card', is_bot: true });

  await connection.send('edit_message', { channel_id: channel.id, message_id: message.id, content: 'changed', embeds: [{ title: 'Other card' }] });
  assert.deepEqual([reader.last('message_updated').message.content, reader.last('message_updated').message.rich_embeds[0].title], ['changed', 'Other card']);
  await connection.send('toggle_message_reaction', { channel_id: channel.id, message_id: asked.id, emoji: '👍' });
  assert.ok(reader.last('message_reactions_updated'));
  await connection.send('delete_message', { channel_id: channel.id, message_id: asked.id });
  assert.ok(await app.models.getMessageById(asked.id), 'needs a right to delete messages of others');
  await connection.send('delete_message', { channel_id: channel.id, message_id: message.id });
  assert.equal(await app.models.getMessageById(message.id), undefined);

  connection.clear();
  await connection.send('send_message', { channel_id: channel.id, content: '', embeds: [{ title: 'x'.repeat(300) }] });
  assert.match(lastError(connection), /embeds\.0\.title/);
  // The embeds of people are not taken.
  await reader.send('send_message', { channel_id: channel.id, content: 'mine', embeds: [{ title: 'Fake' }] });
  assert.equal(reader.last('new_message').message.rich_embeds, undefined);

  const hidden = await app.channel();
  await deny(hidden.id, id, 'view_channel');
  connection.clear();
  await reader.send('send_message', { channel_id: hidden.id, content: 'secret' });
  await connection.send('send_message', { channel_id: hidden.id, content: 'x' });
  assert.deepEqual([connection.last('new_message'), connection.last('message_sent')], [undefined, undefined]);
});

test('kicking, deleting and a new token end a bot', async () => {
  const [kicked, deleted, renewed] = [await newBot('Kicked'), await newBot('Deleted'), await newBot('Renewed')];
  const channel = await app.channel();
  await kicked.connection.send('send_message', { channel_id: channel.id, content: 'keep me' });
  await kicked.connection.send('set_commands', { commands: [{ name: 'gone', description: 'x' }] });
  await admin.send('kick_member', { targetUserId: kicked.id, deleteMode: 'none' });
  await admin.send('delete_bot', { bot_id: deleted.id });
  assert.equal(admin.last('bot_deleted').bot_id, deleted.id);
  await admin.send('reset_bot_token', { bot_id: renewed.id });
  for (const { token, connection } of [kicked, deleted, renewed]) {
    assert.equal(connection.client.ws.readyState, 3);
    assert.equal((await signIn(token)).last('authenticated'), undefined);
  }
  assert.ok((await signIn(admin.last('bot_token').token)).last('authenticated'));
  await admin.send('get_bots', {});
  const ids = admin.last('bots_list').bots.map(({ id }: { id: string }) => id);
  assert.ok(!ids.includes(kicked.id) && !ids.includes(deleted.id) && ids.includes(renewed.id));
  const left = await app.database.prisma.$queryRaw<{ bots: bigint; commands: bigint }[]>`SELECT
    (SELECT COUNT(*) FROM bots WHERE user_id=${kicked.id}) AS bots, (SELECT COUNT(*) FROM bot_commands WHERE bot_id=${kicked.id}) AS commands`;
  assert.deepEqual([Number(left[0]!.bots), Number(left[0]!.commands)], [0, 0]);
  await admin.send('get_messages', { channel_id: channel.id });
  assert.equal(admin.last('messages_list').messages[0].content, 'keep me');

  // Its connection ends after it was removed. Clients add everybody they hear of to the member list.
  const { broadcastPresenceUpdate } = await import('../src/ws/shared/members');
  admin.clear();
  await broadcastPresenceUpdate(kicked.id);
  assert.equal(admin.last('user_presence_updated'), undefined);
  await broadcastPresenceUpdate(renewed.id);
  assert.equal(admin.last('user_presence_updated').user.id, renewed.id);
  assert.ok(!(await app.member('looks around')).last('member_list').members.some(({ id }: { id: string }) => id === kicked.id));
});

const COMMANDS = [{
  name: 'deploy', description: 'Deploys the app', options: [
    { name: 'target', description: 'Where', type: 'string', required: true }, { name: 'times', description: 'How often', type: 'integer' },
    { name: 'dry', description: 'Only try', type: 'boolean' }, { name: 'who', description: 'For whom', type: 'user' }, { name: 'where', description: 'Channel', type: 'channel' }
  ]
}, { name: 'ping', description: 'Pong' }];

test('commands: registering and listing', async () => {
  const channel = await app.channel();
  const { id, connection } = await newBot('Commander');
  const member = await app.member('asker');
  await member.send('set_commands', { commands: COMMANDS });
  assert.equal(lastError(member), 'Only bots have commands');
  for (const commands of [undefined, {}, [1], [{ name: 'Big', description: 'x' }], [{ name: 'a b', description: 'x' }], [{ name: 'x' }], [{ name: 'x', description: 'y'.repeat(101) }],
    [{ name: 'x', description: 'x' }, { name: 'x', description: 'x' }], [{ name: 'x', description: 'x', options: [{ name: 'a', description: 'b', type: 'file' }] }], Array.from({ length: 51 }, (_, i) => ({ name: `c${i}`, description: 'x' }))]) {
    connection.clear();
    await connection.send('set_commands', { commands });
    assert.ok(lastError(connection), JSON.stringify(commands)?.slice(0, 60));
  }
  await connection.send('set_commands', { commands: COMMANDS });
  assert.equal(connection.last('commands_set').count, 2);
  await member.send('get_commands', { channel_id: channel.id });
  const mine = member.last('commands_list').commands.filter(({ bot_id }: any) => bot_id === id);
  assert.deepEqual(mine.map(({ name, online }: any) => [name, online]), [['deploy', true], ['ping', true]]);
  assert.deepEqual(mine[0].options[1], { name: 'times', description: 'How often', type: 'integer', required: false });
  await deny(channel.id, id, 'view_channel');
  await member.send('get_commands', { channel_id: channel.id });
  assert.ok(!member.last('commands_list').commands.some(({ bot_id }: any) => bot_id === id));
  await connection.send('set_commands', { commands: [] });
});

test('commands: using one, with public and private answers', async () => {
  const channel = await app.channel();
  const { id: bot_id, connection: bot } = await newBot('Answerer');
  await bot.send('set_commands', { commands: COMMANDS });
  const [member, other] = [await app.member('user of commands'), await app.member('bystander')];
  const use = (options: unknown, name = 'deploy', channel_id = channel.id) => {
    member.clear();
    bot.clear();
    return member.send('use_command', { channel_id, bot_id, name, options, request_id: 'q' });
  };
  await use({ target: 'live', times: 2, dry: false, who: other.id, extra: 'x' });
  const { id } = member.last('command_sent');
  const got = bot.last('command_used');
  assert.deepEqual([got.id, got.name, got.channel_id, got.user.id, got.user.username], [id, 'deploy', channel.id, member.id, 'user of commands']);
  assert.deepEqual(got.options, { target: 'live', times: 2, dry: false, who: other.id });

  await other.send('answer_command', { id, content: 'fake' });
  assert.equal(lastError(other), 'Only bots answer commands');
  const second = await newBot('Thief');
  await second.connection.send('answer_command', { id, content: 'fake' });
  assert.match(lastError(second.connection), /answered already/);

  other.clear();
  await bot.send('answer_command', { id, content: 'done', private: true, embeds: [{ title: 'Log' }] });
  const answer = member.last('command_answer');
  assert.deepEqual([answer.id, answer.private, answer.message.content, answer.message.rich_embeds[0].title, !!answer.message.user.is_bot], [id, true, 'done', 'Log', true]);
  assert.equal(other.messages.length, 0);
  await bot.send('answer_command', { id, content: 'again' });
  assert.match(lastError(bot), /answered already/);
  await member.send('get_messages', { channel_id: channel.id });
  assert.deepEqual(member.last('messages_list').messages, []);

  await use({}, 'ping');
  await bot.send('answer_command', { id: member.last('command_sent').id, content: 'pong' });
  const { message } = other.last('new_message');
  assert.deepEqual([message.content, message.command], ['pong', { name: 'ping', user_id: member.id }]);
  assert.deepEqual([member.last('command_answer').private, member.last('command_answer').message_id], [false, message.id]);
});

test('commands: what cannot work is explained', async () => {
  const channel = await app.channel();
  const { id: bot_id, connection: bot, token } = await newBot('Fragile');
  await bot.send('set_commands', { commands: COMMANDS });
  const use = async (options: unknown, name = 'deploy', channel_id = channel.id) => {
    // Everybody may only use a few in a row.
    const member = await app.member(`m${++ips}`);
    await member.send('use_command', { channel_id, bot_id, name, options });
    return member;
  };
  for (const options of [undefined, {}, { target: '' }, { target: 5 }, { target: 'x', times: 1.5 }, { target: 'x', times: '1' }, { target: 'x', dry: 'yes' }, { target: 'x', who: 'nobody' }, { target: 'x', where: 'nowhere' }, { target: 'x'.repeat(2001) }]) {
    const member = await use(options);
    assert.ok(lastError(member) && !member.last('command_sent'), JSON.stringify(options)?.slice(0, 60));
  }
  assert.equal(bot.last('command_used'), undefined);
  assert.equal(lastError(await use({}, 'unknown')), 'This command does not exist here');

  const silent = await use({}, 'ping');
  const { expireCommand } = require('../src/ws/features/commands') as typeof import('../src/ws/features/commands');
  const { id } = silent.last('command_sent');
  expireCommand(id);
  assert.deepEqual(silent.last('command_failed'), { id, message: 'Fragile did not answer /ping. It may be busy or broken.' });
  await bot.send('answer_command', { id, content: 'late' });
  assert.match(lastError(bot), /took too long/);

  const quiet = await app.member('quiet');
  await deny(channel.id, quiet.id, 'send_messages');
  await quiet.send('use_command', { channel_id: channel.id, bot_id, name: 'ping' });
  assert.ok(lastError(quiet) && !quiet.last('command_sent'));
  const busy = await app.member('busy');
  for (let i = 0; i < 6; i++) await busy.send('use_command', { channel_id: channel.id, bot_id, name: 'ping' });
  assert.match(lastError(busy), /too fast/);

  const hidden = await app.channel();
  await deny(hidden.id, bot_id, 'view_channel');
  assert.equal(lastError(await use({}, 'ping', hidden.id)), 'This command does not exist here');
  bot.leave();
  assert.equal(lastError(await use({}, 'ping')), 'Fragile is offline, so it cannot answer');
  assert.ok((await signIn(token)).last('authenticated'));
});

test('a bot with the admin role does not count as the admin of a server', async () => {
  const bot = await newBot('Boss');
  await app.makeAdmin(bot.id);
  assert.equal(await app.models.hasAdminUser(), true);
  await app.models.setUserServerRoles(app.serverId, admin.id, []);
  assert.equal(await app.models.hasAdminUser(), false);
  await app.makeAdmin(admin.id);
  await admin.send('delete_bot', { bot_id: bot.id });
});

test('the bot in docs/bots.md works', async () => {
  const [, code] = /```js\n\/\/ bot\.mjs[^\n]*\n([\s\S]*?)```/.exec(readFileSync(join(__dirname, '../../docs/bots.md'), 'utf8').replaceAll('\r\n', '\n')) ?? [];
  await admin.send('create_bot', { name: 'Example' });
  const { token } = admin.last('bot_created');
  const sockets = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  sockets.on('connection', (socket) => {
    const client = app.connectionManager.addClient(socket, '127.0.0.1');
    socket.on('message', (data) => void app.handlers.handleMessage(client, data.toString()));
    socket.on('close', () => { app.handlers.handleClientDisconnect(client); app.connectionManager.removeClient(client); });
  });
  await once(sockets, 'listening');
  const { port } = sockets.address() as AddressInfo;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code!], {
    cwd: join(__dirname, '..'), env: { ...process.env, NODE_OPTIONS: '', SERVER: `ws://127.0.0.1:${port}`, BOT_TOKEN: token }
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data; });
  const until = async (done: () => unknown) => {
    for (;;) {
      if (done()) return;
      if (child.exitCode !== null) throw new Error(`The example ended: ${output}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    await until(() => output.includes('2 commands are ready'));
    const channel = await app.channel();
    const member = await app.member('example user');
    const { id: bot_id } = (await app.models.getUsers()).find(({ username }) => username === 'Example')!;
    await member.send('use_command', { channel_id: channel.id, bot_id, name: 'whoami', options: {} });
    await until(() => member.last('command_answer'));
    assert.equal(member.last('command_answer').message.content, `You are \`${member.id}\``);
    await member.send('use_command', { channel_id: channel.id, bot_id, name: 'roll', options: { sides: 20 } });
    const written = () => member.messages.filter(({ type, payload }) => type === 'new_message' && payload.message.user_id === bot_id).at(-1)?.payload.message.content;
    await until(written);
    assert.match(written(), new RegExp(`^<@${member.id}> rolled \\*\\*\\d+\\*\\* of 20$`));
    member.clear();
    await member.send('send_message', { channel_id: channel.id, content: `hi <@${bot_id}>` });
    await until(written);
    assert.match(written(), /^Hello!/);
    await admin.send('delete_bot', { bot_id });
    if (child.exitCode === null) await once(child, 'exit');
    assert.equal(child.exitCode, 1);
  } finally {
    child.kill();
    sockets.close();
  }
});
