import assert from 'node:assert/strict';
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
});
