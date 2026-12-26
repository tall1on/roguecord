import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { before, beforeEach, test } from 'node:test';
import { startServer, type TestServer } from './harness';

/** What has to be right when several features meet. Each one alone is tested in its own file. */
type Member = Awaited<ReturnType<TestServer['member']>>;
let app: TestServer;
let admin: Member;
let member: Member;

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const attempt = async (c: Member, type: string, payload: object): Promise<string | undefined> => {
  c.clear();
  await c.send(type, payload);
  return c.last('error')?.message;
};
const works = async (c: Member, type: string, payload: object) => assert.equal(await attempt(c, type, payload), undefined, type);
const forbid = (words: string[]) => works(admin, 'save_automod_rule', {
  rule: { kind: 'words', name: 'Words', enabled: true, block: true, config: { words, allowed: [], check_names: false } }
});
const poll = (channel_id: string, question: string) => ({ channel_id, question, answers: [{ text: 'Yes' }, { text: 'No' }], duration_seconds: null });

before(async () => {
  app = await startServer();
  admin = await app.member('admin');
  await app.makeAdmin(admin.id);
  member = await app.member('member');
});
beforeEach(async () => {
  for (const { id } of await app.models.getAutomodRules()) await works(admin, 'delete_automod_rule', { id });
});

test('AutoMod reads polls, and only the names of custom emoji', async () => {
  const { id } = await app.channel();
  await forbid(['*abc*', 'secret']);
  assert.match(await attempt(member, 'create_poll', poll(id, 'Is it a secret?')) ?? '', /not allowed/);
  assert.equal(await attempt(member, 'send_message', { channel_id: id, content: 'hi <:wave:00abc000-0000-4000-8000-000000000abc>' }), undefined);
  assert.match(await attempt(member, 'send_message', { channel_id: id, content: 'hi <:secret:00000000-0000-4000-8000-000000000000>' }) ?? '', /not allowed/);
});

test('who has to accept the rules first can only look at polls, events, stickers and sounds', async () => {
  const { id } = await app.channel();
  await works(admin, 'create_poll', poll(id, 'Yes?'));
  const message = (await app.models.getChannelMessages(id)).messages.at(-1);
  await works(admin, 'create_event', { name: 'Party', description: '', channel_id: null, location: 'Here', starts_at: Date.now() + 3_600_000, ends_at: null, time_zone: 'UTC' });
  const [event] = await app.models.getEvents();
  await works(admin, 'create_expression', { kind: 'sticker', name: 'Wave', data_base64: PIXEL });
  const [sticker] = await app.models.getExpressions();
  await works(admin, 'save_rules_settings', { enabled: true, rules: ['Be kind'] });
  await works(admin, 'ask_rules_again', {});

  const tries: [string, object][] = [
    ['poll_vote', { channel_id: id, message_id: message!.id, answers: [1] }],
    ['set_event_interest', { event_id: event!.id, interested: true }],
    ['send_sticker', { channel_id: id, sticker_id: sticker!.id }],
    ['create_poll', poll(id, 'Me too?')]
  ];
  for (const [type, payload] of tries) assert.ok(await attempt(member, type, payload), `${type} has to wait`);
  assert.match(await attempt(member, ...tries[0]!) ?? '', /Accept the rules/);
  await member.send('get_community_state', {});
  await works(member, 'accept_rules', { version: member.last('community_state').rules.version });
  for (const [type, payload] of tries) await works(member, type, payload);
  await works(admin, 'save_rules_settings', { enabled: false, rules: ['Be kind'] });
});

test('threads have polls and stickers, and forget them when they are deleted', async () => {
  const { id } = await app.channel();
  await works(member, 'get_channels', { threads: true });
  await works(member, 'create_thread', { channel_id: id, name: 'Side talk' });
  const threadId = member.last('thread_created').thread.id as string;
  const [sticker] = (await app.models.getExpressions()).filter(({ kind }) => kind === 'sticker');
  await works(member, 'create_poll', poll(threadId, 'Here too?'));
  await works(member, 'send_sticker', { channel_id: threadId, sticker_id: sticker!.id });
  const { messages } = await app.models.getChannelMessages(threadId);
  const asked = messages.find((message) => 'poll' in message && message.poll)!;
  await works(member, 'poll_vote', { channel_id: threadId, message_id: asked.id, answers: [2] });

  await works(admin, 'get_channels', { threads: true });
  await works(admin, 'update_thread', { thread_id: threadId, locked: true });
  assert.ok(await attempt(member, 'create_poll', poll(threadId, 'Still?')), 'a locked thread takes nothing new');
  await works(admin, 'delete_thread', { thread_id: threadId });
  const left = async (table: string) => (await app.database.db.all(`SELECT * FROM ${table} WHERE message_id IN (SELECT value FROM json_each(?))`, [JSON.stringify(messages.map((message) => message.id))])).length;
  assert.deepEqual([await left('polls'), await left('poll_votes'), await left('message_stickers')], [0, 0, 0]);
});

test('AutoMod treats a thread like its channel, and a new post as one message', async () => {
  const [open, strict] = [await app.channel(), await app.channel()];
  const rule = { kind: 'words', name: 'Words', enabled: true, block: true, config: { words: ['secret'], allowed: [], check_names: false }, exempt_channel_ids: [open.id] };
  await works(admin, 'save_automod_rule', { rule });
  await works(member, 'get_channels', { threads: true });
  assert.match(await attempt(member, 'create_thread', { channel_id: strict.id, name: 'My secret' }) ?? '', /not allowed/);
  await works(member, 'create_thread', { channel_id: open.id, name: 'My secret', content: 'A secret' });
  await works(member, 'send_message', { channel_id: member.last('thread_created').thread.id, content: 'secret' });

  const flood = { flood: { count: 2, seconds: 60 }, repeats: null, mentions: null, emoji: null, lines: null, capitals: null };
  await works(admin, 'save_automod_rule', { rule: { kind: 'spam', name: 'Spam', enabled: true, block: true, config: flood } });
  const writer = await app.member('writer');
  await works(writer, 'get_channels', { threads: true });
  for (const name of ['One', 'Two']) await works(writer, 'create_thread', { channel_id: strict.id, name, content: 'Hello' });
  assert.match(await attempt(writer, 'create_thread', { channel_id: strict.id, name: 'Three', content: 'Hello' }) ?? '', /too quickly/);
});

const newBot = async (name: string) => {
  await works(admin, 'create_bot', { name });
  const { bot, token } = admin.last('bot_created');
  const connection = app.connect('198.51.100.7');
  await connection.send('auth:bot', { token });
  return { id: bot.id as string, connection };
};

test('AutoMod and the rules are for people, not for bots and webhooks', async () => {
  const { id } = await app.channel();
  const bot = await newBot('Helper');
  await works(admin, 'save_automod_rule', { rule: { kind: 'words', name: 'Words', enabled: true, block: true, timeout_seconds: 60, config: { words: ['secret'], allowed: [], check_names: false } } });
  await works(admin, 'save_rules_settings', { enabled: true, rules: ['Be kind'] });
  await works(admin, 'ask_rules_again', {});
  assert.match(await attempt(member, 'send_message', { channel_id: id, content: 'Hi' }) ?? '', /cannot write/);
  await works(bot.connection, 'send_message', { channel_id: id, content: 'A secret', embeds: [{ title: 'secret' }] });
  await works(bot.connection, 'create_poll', poll(id, 'Which secret?'));
  const asked = (await app.models.getChannelMessages(id)).messages.at(-1)!;
  assert.match(await attempt(bot.connection, 'poll_vote', { channel_id: id, message_id: asked.id, answers: [1] }) ?? '', /Bots cannot/);
  await works(admin, 'save_rules_settings', { enabled: false, rules: ['Be kind'] });

  await works(admin, 'create_webhook', { channel_id: id, name: 'News' });
  const { webhook, token } = admin.last('webhook_created');
  const { handleWebhookRequest } = require('../src/http/webhooks') as typeof import('../src/http/webhooks');
  const server = http.createServer((req, res) => void handleWebhookRequest(req, res, new URL(req.url!, 'http://localhost')));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { status } = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/webhooks/${webhook.id}/${token}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'Another secret' })
    });
    assert.equal(status, 204);
  } finally { server.close(); server.closeAllConnections(); }
  assert.deepEqual(await app.database.db.all('SELECT user_id FROM member_timeouts'), []);
});

test('bots answer commands in threads, and leave them when they are deleted', async () => {
  const { id } = await app.channel();
  const bot = await newBot('Dice');
  await works(bot.connection, 'set_commands', { commands: [{ name: 'roll', description: 'Rolls a dice' }] });
  await works(member, 'get_channels', { threads: true });
  await works(member, 'create_thread', { channel_id: id, name: 'Games' });
  const threadId = member.last('thread_created').thread.id as string;
  await works(member, 'get_commands', { channel_id: threadId });
  assert.deepEqual(member.last('commands_list').commands.map(({ name }: { name: string }) => name), ['roll']);
  await works(member, 'use_command', { channel_id: threadId, bot_id: bot.id, name: 'roll' });
  member.clear();
  await works(bot.connection, 'answer_command', { id: bot.connection.last('command_used').id, content: 'Six' });
  assert.equal(member.last('new_message').message.content, 'Six');
  const { isFollowing } = require('../src/threadIndex') as typeof import('../src/threadIndex');
  assert.ok(isFollowing(bot.id, threadId));
  await works(admin, 'delete_bot', { bot_id: bot.id });
  assert.ok(!isFollowing(bot.id, threadId));
  assert.deepEqual(await app.database.db.all('SELECT * FROM thread_followers WHERE user_id = ?', [bot.id]), []);
});
