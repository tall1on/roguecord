import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let sql: TestServer['database']['db'];
let settle: () => Promise<void>;
let admin: Client;
before(async () => {
  s = await startServer();
  sql = s.database.db;
  settle = (require('../src/ws/features/accessSync') as typeof import('../src/ws/features/accessSync')).syncAccess;
  admin = await enter('Admin');
  await s.makeAdmin(admin.id);
  await settle();
});

type Client = Awaited<ReturnType<TestServer['member']>>;
const enter = async (name: string, threads = true): Promise<Client> => {
  const client = await s.member(name);
  await client.send('get_channels', threads ? { threads: true } : undefined);
  return client;
};
const attempt = async (client: Client, type: string, payload: object): Promise<string | undefined> => {
  client.clear();
  await client.send(type, payload);
  return client.last('error')?.message;
};
const forumWith = async (names: string[], extra: object = {}) => {
  await admin.send('create_channel', { name: `forum-${crypto.randomUUID()}`, type: 'forum', category_id: null });
  const channel = admin.last('channel_created').channel;
  assert.equal(await attempt(admin, 'update_forum', { channel_id: channel.id, tags: names.map((name) => ({ name, emoji: null })), ...extra }), undefined);
  const access = await (require('../src/access') as typeof import('../src/access')).getAccess();
  return { id: channel.id as string, tags: access.channel(channel.id)!.tags! };
};
const post = async (client: Client, channelId: string, name: string, extra: object = {}) => {
  assert.equal(await attempt(client, 'create_thread', { channel_id: channelId, name, content: `about ${name}`, ...extra }), undefined);
  return client.last('thread_created').thread as { id: string; starter_message_id: string };
};
const list = async (client: Client, channel_id: string, extra: object = {}) => {
  await client.send('get_threads', { channel_id, ...extra });
  return client.last('threads_page') as { threads: any[]; starters: any[]; next: string | null };
};
const names = (page: { threads: any[] }) => page.threads.map(({ name }) => name);

test('older apps never hear of a forum', async () => {
  const [current, old] = [await enter('Current'), await enter('Old', false)];
  const { id } = await forumWith(['one']);
  assert.equal(current.last('channel_created').channel.type, 'forum');
  await old.send('get_channels', {});
  assert.ok(!old.messages.some(({ type, payload }) => type !== 'channel_permissions' && !payload.permissions && JSON.stringify(payload).includes(id)));
  assert.ok(!JSON.stringify(old.last('channels_list').channels).includes('forum'));
  assert.equal(old.last('channels_list').threads, undefined);
  assert.equal(await attempt(current, 'send_message', { channel_id: id, content: 'x' }), 'Message channel not found', 'a forum has no messages of its own');
});

test('a post has a title, a text, files and tags', async () => {
  const [anna, ben] = [await enter('Anna'), await enter('Ben')];
  const forum = await forumWith(['Bug', 'Idea']);
  const [bug, idea] = forum.tags;
  const upload = await s.upload(anna, forum.id, 'shot.png', 'not really');
  const created = await post(anna, forum.id, 'It crashes', { content: 'Often', upload_ids: [upload], tag_ids: [bug.id] });
  const page = await list(ben, forum.id);
  assert.deepEqual([names(page), page.threads[0].tag_ids, page.threads[0].message_count], [['It crashes'], [bug.id], 1]);
  assert.deepEqual([page.starters[0].content, page.starters[0].attachments[0].original_name, page.starters[0].channel_id], ['Often', 'shot.png', created.id]);
  assert.equal(page.starters[0].thread, undefined, 'the message does not show the thread that it is in');
  await ben.send('get_messages', { channel_id: created.id });
  assert.equal(ben.last('messages_list').messages[0].thread, undefined);

  for (const [extra, answer] of [
    [{ content: '' }, 'A message needs some text'], [{ name: '' }, 'A name is required'], [{ tag_ids: ['nope'] }, 'This tag no longer exists'],
    [{ tag_ids: 'x' }, 'A post can have up to 5 tags'], [{ message_id: created.starter_message_id }, 'Message not found']
  ] as const) assert.equal(await attempt(ben, 'create_thread', { channel_id: forum.id, name: 'x', content: 'x', ...extra }), answer);
  assert.equal(names(await list(ben, forum.id)).length, 1, 'nothing was left behind');

  assert.equal(await attempt(ben, 'update_thread', { thread_id: created.id, tag_ids: [idea.id] }), 'You cannot change this thread');
  assert.equal(await attempt(anna, 'update_thread', { thread_id: created.id, tag_ids: [idea.id] }), undefined);
  assert.deepEqual(ben.last('thread_updated').thread.tag_ids, [idea.id]);
});

test('whoever manages the channel manages its tags', async () => {
  const anna = await enter('Anna2');
  const forum = await forumWith(['Bug', 'Idea']);
  const change = (client: Client, payload: object) => attempt(client, 'update_forum', { channel_id: forum.id, ...payload });
  assert.match((await change(anna, { tags: [] }))!, /Insufficient permissions/);
  const created = await post(anna, forum.id, 'Tagged', { tag_ids: forum.tags.map(({ id }) => id) });

  for (const [tags, answer] of [
    ['x', 'A forum can have up to 20 tags'], [Array(21).fill({ name: 'x' }), 'A forum can have up to 20 tags'], [[null], 'The name of a tag has to have 1 to 20 characters'],
    [[{ name: 'x'.repeat(21) }], 'The name of a tag has to have 1 to 20 characters'], [[{ name: 'a' }, { name: 'A' }], 'There are two tags with the name A'],
    [[{ name: 'a', emoji: '<b>' }], 'Invalid emoji']
  ] as const) assert.equal(await change(admin, { tags }), answer);

  const foreign = (await forumWith(['Other'])).tags[0];
  const [bug] = forum.tags;
  anna.clear();
  assert.equal(await change(admin, { tags: [{ id: foreign.id, name: 'Stolen' }, { ...bug, name: 'Defect', emoji: '🐛' }], tag_required: true }), undefined);
  const { tags, tag_required } = anna.last('channels_reordered').channels.find(({ id }: any) => id === forum.id);
  assert.deepEqual([tags[1], tag_required], [{ id: bug.id, name: 'Defect', emoji: '🐛' }, 1]);
  assert.notEqual(tags[0].id, foreign.id, 'a tag of another forum stays there');
  assert.deepEqual((await list(anna, forum.id)).threads[0].tag_ids, [bug.id], 'a deleted tag disappears from the posts');
  assert.equal(await attempt(anna, 'create_thread', { channel_id: forum.id, name: 'x', content: 'x' }), 'Choose at least one tag');
  assert.equal(await attempt(anna, 'update_thread', { thread_id: created.id, tag_ids: [] }), 'Choose at least one tag');
});

test('a few posts can be pinned, and stay on top and open', async () => {
  const anna = await enter('Anna3');
  const forum = await forumWith([]);
  const posts = [];
  for (let i = 0; i < 7; i++) posts.push(await post(anna, forum.id, `p${i}`));
  assert.equal(await attempt(anna, 'update_thread', { thread_id: posts[0]!.id, pinned: true }), 'You cannot change this thread');
  for (const { id } of posts.slice(0, 5)) assert.equal(await attempt(admin, 'update_thread', { thread_id: id, pinned: true }), undefined);
  assert.match((await attempt(admin, 'update_thread', { thread_id: posts[5]!.id, pinned: true }))!, /^A forum can have up to 5 pinned posts/);
  const page = await list(anna, forum.id);
  assert.deepEqual([page.threads.slice(0, 5).every(({ pinned }) => pinned), page.threads.length], [true, 7]);
  assert.deepEqual(names(await list(anna, forum.id, { search: 'p3' })), ['p3'], 'a search finds pinned posts too');
  const archived = await s.models.archiveIdleThreads(Date.now() + 30 * 24 * 3_600_000);
  assert.deepEqual([archived.includes(posts[0]!.id), archived.includes(posts[6]!.id)], [false, true]);
  const text = await s.channel();
  await settle();
  await anna.send('create_thread', { channel_id: text.id, name: 'x' });
  assert.equal(await attempt(admin, 'update_thread', { thread_id: anna.last('thread_created').thread.id, pinned: true }), 'Only posts in forums can be pinned');
});

test('slowmode in a forum is about new posts', async () => {
  const anna = await enter('Anna4');
  const forum = await forumWith([]);
  assert.equal(await attempt(admin, 'update_channel', { channel_id: forum.id, slowmode_seconds: 30, topic: 'Be nice' }), undefined);
  await post(anna, forum.id, 'first');
  assert.match((await attempt(anna, 'create_thread', { channel_id: forum.id, name: 'x', content: 'x' }))!, /^Slowmode is on/);
});

test('thousands of posts are read by page, with an index', async () => {
  const anna = await enter('Anna5');
  const forum = await forumWith(['Rare', 'Often']);
  const [rare, often] = forum.tags.map(({ id }) => id);
  const total = 5000;
  // Several at a time have the same activity, as after an import.
  const rows = JSON.stringify(Array.from({ length: total }, (_, i) => [`post-${String(i).padStart(5, '0')}`, `Title ${i}${i % 1000 ? '' : ' Ünique'}`, 1e12 + Math.floor(i / 7), 2e12 - i]));
  await sql.run("INSERT INTO channels (id, name, type) SELECT value ->> 0, value ->> 1, 'thread' FROM json_each(?)", [rows]);
  await sql.run(`INSERT INTO threads (channel_id, parent_id, creator_id, last_activity_at, created_at) SELECT value ->> 0, ?, ?, value ->> 2, value ->> 3 FROM json_each(?)`, [forum.id, anna.id, rows]);
  await sql.run('INSERT INTO thread_tags SELECT channel_id, CASE WHEN rowid % 500 THEN ? ELSE ? END FROM threads WHERE parent_id = ?', [often, rare, forum.id]);
  const { rememberThread } = require('../src/threadIndex') as typeof import('../src/threadIndex');
  for (const [id, name] of JSON.parse(rows)) rememberThread({ id, parent_id: forum.id, name, creator_id: anna.id, locked: false, archived: false, followers: new Set() });

  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof list>> = await list(anna, forum.id, { cursor });
    assert.ok(page.threads.length <= 25);
    seen.push(...page.threads.map(({ id }) => id));
    cursor = page.next;
  } while (cursor && seen.length < 500);
  const expected = Array.from({ length: total }, (_, i) => `post-${String(total - 1 - i).padStart(5, '0')}`);
  assert.deepEqual(seen, expected.slice(0, seen.length), 'no post is missing or there twice');
  assert.equal((await list(anna, forum.id, { sort: 'created' })).threads[0].id, 'post-00000');
  assert.deepEqual(names(await list(anna, forum.id, { search: 'unique 3' })), ['Title 3000 Ünique']);
  const tagged = await list(anna, forum.id, { tag_ids: [rare] });
  assert.ok(tagged.threads.length > 5 && tagged.threads.every(({ tag_ids }) => tag_ids[0] === rare));
  assert.equal((await list(anna, forum.id, { tag_ids: [rare, often] })).threads.length, 0);

  const { buildThreadQuery, threadQuerySql } = s.models;
  for (const sort of ['activity', 'created'] as const) for (const archived of [undefined, false]) for (const next of [undefined, '1000000000300|post-02100']) {
    const { sql: rest, params } = buildThreadQuery({ parentId: forum.id, sort, archived, tagIds: [], cursor: next }, 25);
    const plan = (await sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${threadQuerySql(rest)}`, params)).map(({ detail }) => detail).join('\n');
    assert.match(plan, sort === 'activity' ? /SEARCH t USING INDEX idx_threads_(activity|archived) \(parent_id=\?/ : /SEARCH t USING INDEX idx_threads_created \(parent_id=\?/, plan);
    assert.ok(!/SCAN (t|c)\b|USE TEMP B-TREE/.test(plan), plan);
  }
  const listed = (await sql.all<{ detail: string }>("EXPLAIN QUERY PLAN SELECT * FROM channels WHERE type <> 'thread'")).map(({ detail }) => detail).join();
  assert.match(listed, /idx_channels_listed/, 'threads cost nothing where channels are listed');
});
