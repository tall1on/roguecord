import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

type Member = Awaited<ReturnType<TestServer['member']>>;

let s: TestServer;
let everyone: string;
let startPolls: () => Promise<void>;
before(async () => {
  s = await startServer();
  everyone = (await s.models.getServerRoles(s.serverId)).find(({ key }) => key === 'all_users')!.id;
  ({ startPolls } = require('../src/ws/features/polls') as typeof import('../src/ws/features/polls'));
});

const poll = (channel_id: string, more: object = {}) => ({ channel_id, question: 'Pizza or pasta?', answers: [{ text: 'Pizza', emoji: '🍕' }, { text: 'Pasta' }], ...more });
const settled = async (done: () => boolean) => {
  for (let i = 0; i < 500 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(done(), 'did not happen');
};
async function attempt(c: Member, type: string, payload: object): Promise<string | undefined> {
  c.clear();
  await c.send(type, payload);
  return c.last('error')?.message;
}
async function create(c: Member, channelId: string, more?: object): Promise<string> {
  assert.equal(await attempt(c, 'create_poll', poll(channelId, more)), undefined);
  return c.last('poll_created').message_id;
}
const deny = (channelId: string, permission: 'view_channel' | 'read_message_history' | 'create_polls' | 'send_messages') =>
  s.models.setPermissionOverride({ target_type: 'channel', target_id: channelId, subject_type: 'role', subject_id: everyone, allow: [], deny: [permission] });
const history = async (c: Member, channelId: string) => {
  await c.send('get_messages', { channel_id: channelId });
  return c.last('messages_list').messages as any[];
};

test('a poll is a message that everybody gets, and that search and previews understand', async () => {
  const [author, reader] = [await s.member('Author'), await s.member('Reader')];
  const channel = await s.channel();
  await author.send('create_poll', poll(channel.id, { question: ' Is *this*  @everyone <@x> https://a.example? ', duration_seconds: 3600, multiple: true, request_id: 'r1' }));
  assert.equal(author.last('poll_created').request_id, 'r1');
  const { message } = reader.last('new_message');
  const { ends_at, ...rest } = message.poll;
  assert.deepEqual(rest, {
    question: 'Is *this* @everyone <@x> https://a.example?', answers: [{ id: 1, text: 'Pizza', emoji: '🍕' }, { id: 2, text: 'Pasta', emoji: null }],
    multiple: true, anonymous: false, results: 'always', ended_at: null, voters: 0, counts: [0, 0]
  });
  assert.ok(Math.abs(ends_at - Date.now() - 3_600_000) < 60_000);
  assert.deepEqual([message.mentions, message.embeds], [{ users: [], roles: [], everyone: false }, []]);
  const { parseMessageText } = require('../src/messageText') as typeof import('../src/messageText');
  const { plainTextOf } = require('../src/plainText') as typeof import('../src/plainText');
  const text = plainTextOf(parseMessageText(message.content), { users: new Map(), roles: new Map(), channels: new Map() });
  assert.equal(text, 'Poll: Is *this* @everyone <@x> https://a.example?\n1. 🍕 Pizza\n2. Pasta');

  assert.deepEqual((await history(reader, channel.id))[0].poll, message.poll);
  await reader.send('search_messages', { query: 'pasta' });
  assert.equal(reader.last('search_results').messages[0].id, message.id);
  assert.match(await attempt(author, 'edit_message', { channel_id: channel.id, message_id: message.id, content: 'x' }) ?? '', /cannot be changed/);
});

test('bad polls are refused', async () => {
  const member = await s.member('Fuzzer');
  const channel = await s.channel();
  const answers = (count: number) => Array.from({ length: count }, (_, index) => ({ text: `a${index}` }));
  for (const more of [
    { question: '' }, { question: 5 }, { question: 'x'.repeat(301) }, { question: ' \n ' }, { answers: [] }, { answers: answers(1) }, { answers: answers(11) }, { answers: 'ab' },
    { answers: [null, { text: 'a' }] }, { answers: [{ text: 'a' }, { text: ' A ' }] }, { answers: [{ text: 'a' }, { text: 'x'.repeat(56) }] },
    { answers: [{ text: 'a', emoji: '<b>' }, { text: 'b' }] }, { answers: [{ text: 'a', emoji: {} }, { text: 'b' }] },
    { results: 'never' }, { duration_seconds: 60 }, { duration_seconds: 15 * 86_400 }, { duration_seconds: '3600' }, { duration_seconds: 3600.5 }
  ]) assert.ok(await attempt(member, 'create_poll', poll(channel.id, more)), JSON.stringify(more));
  for (const payload of [null, {}, { channel_id: {} }]) {
    member.clear();
    await member.send('create_poll', payload);
    assert.equal(member.last('error').message, 'Message channel not found');
  }
  for (const type of ['voice', 'rss'] as const) assert.ok(await attempt(member, 'create_poll', poll((await s.channel(type)).id)));
  assert.equal(await s.database.prisma.polls.count({ where: { message_id: { notIn: (await s.database.prisma.messages.findMany()).map(({ id }) => id) } } }), 0);
  assert.equal((await history(member, channel.id)).length, 0);
});

test('creating needs the right, and slowmode counts', async () => {
  const [member, other] = [await s.member('Asker'), await s.member('Muted')];
  const [closed, silent, hidden, slow] = [await s.channel(), await s.channel(), await s.channel(), await s.channel()];
  await deny(closed.id, 'create_polls');
  await deny(silent.id, 'send_messages');
  await deny(hidden.id, 'view_channel');
  assert.match(await attempt(member, 'create_poll', poll(closed.id)) ?? '', /cannot create polls/);
  assert.match(await attempt(member, 'create_poll', poll(silent.id)) ?? '', /cannot write/);
  assert.equal(await attempt(member, 'create_poll', poll(hidden.id)), 'Message channel not found');
  await s.models.updateChannel(slow.id, { slowmode_seconds: 60 });
  await create(member, slow.id);
  assert.match(await attempt(member, 'create_poll', poll(slow.id)) ?? '', /Slowmode/);
  const admin = await s.member('Judge');
  await s.makeAdmin(admin.id);
  await admin.send('timeout_member', { targetUserId: other.id, duration_seconds: 600 });
  assert.ok(await attempt(other, 'create_poll', poll(slow.id)));
});

test('nobody can create polls without end', async () => {
  const member = await s.member('Spammer');
  const channel = await s.channel();
  for (let i = 0; i < 5; i++) await create(member, channel.id, { question: `Question ${i}` });
  assert.match(await attempt(member, 'create_poll', poll(channel.id)) ?? '', /many polls/);
});

test('voting, changing and taking back reaches all devices, and many votes become few updates', async () => {
  const author = await s.member('Host');
  const voters = [await s.member('V1'), await s.member('V2'), await s.member('V3')];
  const second = await s.member('V1', undefined, voters[0]!.pair);
  const channel = await s.channel();
  const id = await create(author, channel.id);
  const vote = (c: Member, ...answers: unknown[]) => attempt(c, 'poll_vote', { channel_id: channel.id, message_id: id, answers });
  author.clear();
  assert.equal(await vote(voters[0]!, 1), undefined);
  assert.deepEqual(second.last('poll_votes'), { channel_id: channel.id, polls: [{ message_id: id, answers: [1], voters: 1, counts: [1, 0] }] });
  assert.equal(author.last('poll_votes'), undefined, 'the choice of others stays theirs');
  for (let i = 0; i < 5; i++) for (const c of voters) await vote(c, 1 + i % 2);
  await vote(voters[2]!, 2);
  await settled(() => author.last('poll_updated')?.poll.counts.join() === '2,1');
  assert.equal(author.last('poll_updated').poll.voters, 3);
  // One right away and one after each second that this took.
  assert.ok(author.messages.filter(({ type }) => type === 'poll_updated').length < 9);
  await vote(voters[2]!);
  await settled(() => author.last('poll_updated')?.poll.counts.join() === '2,0');

  for (const bad of [[3], [0], ['1'], [1, 1], [1, 2], [null], [1, 2, 3]]) assert.ok(await vote(voters[0]!, ...bad), JSON.stringify(bad));
  for (const answers of [undefined, 'x', { length: 1 }]) assert.ok(await attempt(voters[0]!, 'poll_vote', { channel_id: channel.id, message_id: id, answers }));
  await voters[1]!.send('get_poll_votes', { channel_id: channel.id, message_ids: [id, 'other'] });
  assert.deepEqual(voters[1]!.last('poll_votes').polls, [{ message_id: id, answers: [1], voters: 2, counts: [2, 0] }]);
  for (const message_ids of [undefined, [5], Array(101).fill('x')]) assert.ok(await attempt(author, 'get_poll_votes', { channel_id: channel.id, message_ids }));
});

test('several answers count one voter, also when two devices vote at once', async () => {
  const [author, voter] = [await s.member('Multi'), await s.member('Quick')];
  const channel = await s.channel();
  const many = await create(author, channel.id, { multiple: true });
  await voter.send('poll_vote', { channel_id: channel.id, message_id: many, answers: [2, 1] });
  assert.deepEqual(voter.last('poll_votes').polls[0], { message_id: many, answers: [1, 2], voters: 1, counts: [1, 1] });
  const single = await create(author, channel.id);
  await Promise.all([1, 2, 1, 2].map((answer) => voter.send('poll_vote', { channel_id: channel.id, message_id: single, answers: [answer] })));
  assert.equal(await s.database.prisma.poll_votes.count({ where: { message_id: single } }), 1);
});

test('hidden results stay hidden until one voted, or until the end', async () => {
  const [author, voter, other] = [await s.member('Secret'), await s.member('Seer'), await s.member('Blind')];
  const channel = await s.channel();
  const voted = await create(author, channel.id, { results: 'voted' });
  const end = await create(author, channel.id, { results: 'end' });
  other.clear();
  for (const id of [voted, end]) await voter.send('poll_vote', { channel_id: channel.id, message_id: id, answers: [1] });
  const [first, second] = voter.messages.filter(({ type }) => type === 'poll_votes').map(({ payload }) => payload.polls[0]);
  assert.deepEqual([first.counts, second.counts, second.voters], [[1, 0], null, 1]);
  const updates = () => other.messages.filter(({ type, payload }) => type === 'poll_updated' && [voted, end].includes(payload.message_id));
  await settled(() => updates().length >= 2);
  await author.send('poll_vote', { channel_id: channel.id, message_id: voted, answers: [2] });
  await settled(() => voter.last('poll_counts')?.counts.join() === '1,1');
  assert.ok(updates().every(({ payload }) => payload.poll.counts === null));
  assert.equal(other.last('poll_counts'), undefined);
  assert.ok((await history(other, channel.id)).every(({ poll: shown }) => shown.counts === null));
  await other.send('get_poll_votes', { channel_id: channel.id, message_ids: [voted, end] });
  assert.ok(other.last('poll_votes').polls.every(({ counts }: any) => counts === null));
  for (const message_id of [voted, end]) assert.match(await attempt(other, 'get_poll_voters', { channel_id: channel.id, message_id, answer: 1 }) ?? '', /hidden/);
  assert.equal(await attempt(voter, 'get_poll_voters', { channel_id: channel.id, message_id: voted, answer: 1 }), undefined);

  assert.equal(await attempt(author, 'end_poll', { channel_id: channel.id, message_id: end }), undefined);
  assert.deepEqual(other.last('poll_updated').poll.counts, [1, 0]);
  assert.equal(await attempt(other, 'get_poll_voters', { channel_id: channel.id, message_id: end, answer: 1 }), undefined);
});

test('the voters of an anonymous poll stay unknown, also to admins', async () => {
  const [admin, voter] = [await s.member('Root'), await s.member('Shy')];
  await s.makeAdmin(admin.id);
  const channel = await s.channel();
  const [secret, open] = [await create(admin, channel.id, { anonymous: true }), await create(admin, channel.id)];
  admin.clear();
  for (const id of [secret, open]) await voter.send('poll_vote', { channel_id: channel.id, message_id: id, answers: [2] });
  assert.match(await attempt(admin, 'get_poll_voters', { channel_id: channel.id, message_id: secret, answer: 2 }) ?? '', /anonymous/);
  assert.equal(admin.last('poll_voters'), undefined);
  await admin.send('get_poll_voters', { channel_id: channel.id, message_id: open, answer: 2, request_id: 'q' });
  const { voters, ...rest } = admin.last('poll_voters');
  assert.deepEqual(rest, { request_id: 'q', message_id: open, answer: 2, total: 1, next: null });
  assert.deepEqual([voters.length, voters[0].user_id, voters[0].username], [1, voter.id, 'Shy']);
  await admin.send('end_poll', { channel_id: channel.id, message_id: secret });
  const about = admin.messages.filter(({ payload }) => JSON.stringify(payload).includes(secret));
  assert.ok(about.length && !JSON.stringify(about).includes(voter.id));
});

test('long lists of voters come in pages', async () => {
  const author = await s.member('Popular');
  const channel = await s.channel();
  const id = await create(author, channel.id);
  await s.database.db.run(`INSERT INTO users (id, username, public_key) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
    SELECT 'many-' || i, 'Many ' || i, 'many-' || i FROM n`);
  await s.database.db.run("INSERT INTO poll_votes (message_id, user_id, answer) SELECT ?, id, 1 FROM users WHERE id LIKE 'many-%'", [id]);
  await author.send('get_poll_voters', { channel_id: channel.id, message_id: id, answer: 1 });
  const first = author.last('poll_voters');
  await author.send('get_poll_voters', { channel_id: channel.id, message_id: id, answer: 1, after: first.next });
  const second = author.last('poll_voters');
  assert.deepEqual([first.voters.length, second.voters.length, first.total, second.next], [50, 10, 60, null]);
  assert.equal(new Set([...first.voters, ...second.voters].map(({ user_id }) => user_id)).size, 60);
  await s.database.db.run("DELETE FROM users WHERE id LIKE 'many-%'");
  assert.equal(await s.database.prisma.poll_votes.count({ where: { message_id: id } }), 0);
});

test('who cannot see a poll, or is timed out, cannot vote', async () => {
  const [admin, member] = [await s.member('Guard'), await s.member('Outsider')];
  await s.makeAdmin(admin.id);
  const [hidden, recent, open] = [await s.channel(), await s.channel(), await s.channel()];
  await deny(hidden.id, 'view_channel');
  await deny(recent.id, 'read_message_history');
  const ids = [await create(admin, hidden.id), await create(admin, recent.id), await create(admin, open.id)];
  assert.ok(!member.messages.some(({ payload }) => payload.message?.channel_id === hidden.id));
  for (const type of ['poll_vote', 'get_poll_voters', 'end_poll']) {
    assert.equal(await attempt(member, type, { channel_id: hidden.id, message_id: ids[0], answers: [1], answer: 1 }), 'Message channel not found');
    assert.match(await attempt(member, type, { channel_id: recent.id, message_id: ids[1], answers: [1], answer: 1 }) ?? '', /history/);
    assert.equal(await attempt(member, type, { channel_id: open.id, message_id: ids[0], answers: [1], answer: 1 }), 'Message not found');
  }
  await member.send('get_poll_votes', { channel_id: open.id, message_ids: ids });
  assert.deepEqual(member.last('poll_votes').polls.map(({ message_id }: any) => message_id), [ids[2]]);
  await admin.send('timeout_member', { targetUserId: member.id, duration_seconds: 600 });
  assert.match(await attempt(member, 'poll_vote', { channel_id: open.id, message_id: ids[2], answers: [1] }) ?? '', /timed out/);
});

test('authors and moderators of lower members end polls, once', async () => {
  const [author, member, moderator, admin] = [await s.member('Owner'), await s.member('Nobody'), await s.member('Mod'), await s.member('Chief')];
  await s.grant(moderator.id, ['manage_messages']);
  await s.makeAdmin(admin.id);
  const channel = await s.channel();
  const [own, lower, higher] = [await create(author, channel.id, { question: 'Mine' }), await create(author, channel.id), await create(admin, channel.id)];
  const end = (c: Member, message_id: string) => attempt(c, 'end_poll', { channel_id: channel.id, message_id });
  assert.match(await end(member, own) ?? '', /Only its author/);
  assert.match(await end(moderator, higher) ?? '', /below your highest role/);
  await member.send('poll_vote', { channel_id: channel.id, message_id: own, answers: [1] });
  assert.equal(await end(author, own), undefined);
  const result = author.last('new_message').message;
  assert.deepEqual([result.reply_to_message_id, result.user.username], [own, 'System']);
  assert.equal(result.content, 'The poll **Mine** has ended. The winner is **🍕 Pizza** with 1 of 1 voter (100%).');
  assert.match(await end(author, own) ?? '', /has ended/);
  assert.match(await attempt(member, 'poll_vote', { channel_id: channel.id, message_id: own, answers: [2] }) ?? '', /has ended/);
  assert.equal(await end(moderator, lower), undefined);
  assert.match(moderator.last('new_message').message.content, /Nobody voted/);
  const entries = await s.database.prisma.audit_log.findMany({ where: { action: 'poll.end' } });
  assert.deepEqual(entries.map(({ actor_id, target_id }) => [actor_id, target_id]), [[moderator.id, lower]]);
});

test('polls end on time after a restart, and say so once', async () => {
  const [author, voter] = [await s.member('Late'), await s.member('Voter')];
  const channel = await s.channel();
  const [due, cut, later] = [await create(author, channel.id, { duration_seconds: 3600 }), await create(author, channel.id), await create(author, channel.id, { duration_seconds: 7200 })];
  for (const answer of [1, 2]) await (answer === 1 ? author : voter).send('poll_vote', { channel_id: channel.id, message_id: due, answers: [answer] });
  // The first should have ended while the server was off, and it stopped between the end of the second and its message.
  await s.database.prisma.polls.update({ where: { message_id: due }, data: { ends_at: Date.now() - 1000 } });
  await s.database.prisma.polls.update({ where: { message_id: cut }, data: { ended_at: Date.now() - 1000 } });
  await s.database.prisma.polls.create({ data: { message_id: 'without message', question: 'x', answers: '[]' } });
  assert.match(await attempt(voter, 'poll_vote', { channel_id: channel.id, message_id: due, answers: [1] }) ?? '', /has ended/, 'late votes do not count');
  voter.clear();
  await startPolls();
  await startPolls();
  const results = voter.messages.filter(({ type }) => type === 'new_message').map(({ payload }) => payload.message);
  assert.deepEqual(results.map(({ reply_to_message_id }) => reply_to_message_id).sort(), [due, cut].sort());
  assert.match(results.find((message) => message.reply_to_message_id === due).content, /tie between \*\*🍕 Pizza\*\* and \*\*Pasta\*\* with 1 of 2 voters \(50%\) each/);
  assert.ok(voter.last('poll_updated').poll.ended_at);
  assert.equal((await s.models.getPoll(later))!.ended_at, null);
  assert.equal(await s.models.getPoll('without message'), undefined);
  assert.equal(await s.database.prisma.polls.count({ where: { message_id: 'without message' } }), 0);
});

test('nothing stays of a deleted poll', async () => {
  const author = await s.member('Cleaner');
  const channel = await s.channel();
  const id = await create(author, channel.id);
  await author.send('poll_vote', { channel_id: channel.id, message_id: id, answers: [1] });
  await author.send('delete_message', { channel_id: channel.id, message_id: id });
  assert.deepEqual([await s.database.prisma.polls.count({ where: { message_id: id } }), await s.database.prisma.poll_votes.count({ where: { message_id: id } })], [0, 0]);
  const gone = await create(author, channel.id);
  await s.models.deleteChannel(channel.id);
  assert.equal(await s.database.prisma.polls.count({ where: { message_id: gone } }), 0);
});
