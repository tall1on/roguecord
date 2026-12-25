import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let invalidate: () => void;
before(async () => {
  s = await startServer();
  invalidate = (require('../src/access') as typeof import('../src/access')).invalidateAccess;
});

type Client = Awaited<ReturnType<TestServer['member']>>;
const search = async (client: Client, payload: object) => {
  client.clear();
  await client.send('search_messages', { request_id: 'r', ...payload });
  return client.last('search_results') as { request_id: string; messages: any[]; next: string | null } | undefined;
};
const texts = async (client: Client, payload: object) => (await search(client, payload))!.messages.map((message) => message.content);
const deny = async (channelId: string, userId: string, permissions: string[]) => {
  await s.models.setPermissionOverride({ target_type: 'channel', target_id: channelId, subject_type: 'member', subject_id: userId, allow: [], deny: permissions as any });
  invalidate();
};

test('finds words, beginnings and phrases, and follows edits and deletions', async () => {
  const anna = await s.member('Anna');
  const { id } = await s.channel();
  const add = (content: string) => s.models.createMessage(id, anna.id, content);
  const first = await add('The quick brown Fuchs');
  await add('quick thinking, brown bread');
  const umlaut = await add('Schöne Grüße aus Köln');
  assert.deepEqual(await texts(anna, { query: 'quick brown' }), ['quick thinking, brown bread', 'The quick brown Fuchs']);
  assert.deepEqual(await texts(anna, { query: '"quick brown"' }), ['The quick brown Fuchs']);
  assert.deepEqual(await texts(anna, { query: 'thin' }), ['quick thinking, brown bread']);
  assert.deepEqual(await texts(anna, { query: 'hinking' }), []);
  assert.deepEqual(await texts(anna, { query: 'grusse koln' }), []);
  assert.deepEqual(await texts(anna, { query: 'SCHONE koln' }), ['Schöne Grüße aus Köln']);
  await anna.send('edit_message', { channel_id: id, message_id: first.id, content: 'something else' });
  assert.deepEqual(await texts(anna, { query: 'fuchs' }), []);
  assert.deepEqual(await texts(anna, { query: 'something' }), ['something else']);
  await anna.send('delete_message', { channel_id: id, message_id: umlaut.id });
  assert.deepEqual(await texts(anna, { query: 'schöne' }), []);
  // Nothing of it is left behind.
  const rows = async (table: string) => (await s.database.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n;
  assert.equal(await rows('message_search_entries'), await rows('messages'));
  anna.leave();
});

test('only finds what the member may see and read', async () => {
  const [anna, ben] = [await s.member('Anna'), await s.member('Ben')];
  const [open, hidden, unreadable] = [await s.channel(), await s.channel(), await s.channel('rss')];
  for (const { id } of [open, hidden, unreadable]) await s.models.createMessage(id, anna.id, `treasure in ${id}`);
  assert.equal((await search(ben, { query: 'treasure' }))!.messages.length, 3);
  await deny(hidden.id, ben.id, ['view_channel']);
  await deny(unreadable.id, ben.id, ['read_message_history']);
  assert.deepEqual((await search(ben, { query: 'treasure' }))!.messages.map((message) => message.channel_id), [open.id]);
  assert.deepEqual((await search(ben, { author_id: anna.id, after: '2020-01-01T00:00:00.000Z' }))!.messages.map((message) => message.channel_id)
    .filter((id) => id === hidden.id || id === unreadable.id), []);
  for (const { id } of [hidden, unreadable, { id: 'nothing' }]) {
    assert.deepEqual(await search(ben, { query: 'treasure', channel_id: id }), { request_id: 'r', messages: [], next: null });
  }
  assert.equal((await search(anna, { query: 'treasure' }))!.messages.length, 3);
  // Without signing in, nothing is answered.
  const stranger = s.connect();
  await stranger.send('search_messages', { query: 'treasure' });
  assert.deepEqual(stranger.messages, []);
  anna.leave(); ben.leave();
});

test('filters and pages', async () => {
  const [anna, ben] = [await s.member('Anna'), await s.member('Ben')];
  const [one, two] = [await s.channel(), await s.channel()];
  const add = (channelId: string, author: Client, content: string) => s.models.createMessage(channelId, author.id, content);
  const picture = await add(one.id, anna, 'needle picture');
  await s.models.createMessageAttachment({ messageId: picture.id, originalName: 'Photo.PNG', storageName: 'x', mimeType: null, sizeBytes: 1 });
  const document = await add(two.id, ben, 'needle document');
  await s.models.createMessageAttachment({ messageId: document.id, originalName: 'a.pdf', storageName: 'y', mimeType: 'application/pdf', sizeBytes: 1 });
  await add(one.id, ben, 'needle https://example.com');
  await s.database.db.run("UPDATE messages SET created_at='2025-03-01 12:00:00' WHERE id=?", [picture.id]);
  const base = { query: 'needle' };
  for (const query of ['needle', '']) {
    assert.deepEqual(await texts(anna, { query, has: ['image'] }), ['needle picture']);
    assert.deepEqual((await texts(anna, { query, has: ['file'] })).sort(), ['needle document', 'needle picture']);
    assert.deepEqual(await texts(anna, { query, has: ['link'], channel_id: one.id }), ['needle https://example.com']);
    assert.deepEqual(await texts(anna, { query, before: '2025-03-01T12:00:01.000Z' }), ['needle picture']);
    assert.deepEqual(await texts(anna, { query, after: '2025-03-01T12:00:00.000Z', before: '2025-03-02T00:00:00.000Z' }), ['needle picture']);
    assert.deepEqual(await texts(anna, { query, channel_id: two.id, author_id: ben.id }), ['needle document']);
    assert.deepEqual(await texts(anna, { query, channel_id: two.id, author_id: anna.id }), []);
  }
  assert.deepEqual(await texts(anna, { ...base, has: ['file', 'link'] }), []);

  const sent: string[] = [];
  for (let i = 0; i < 60; i++) sent.unshift((await add(two.id, ben, `needle ${i}`)).id);
  for (const query of ['needle', '']) {
    const found: string[] = [];
    let cursor: string | null = null;
    do {
      const page: any = await search(anna, { query, channel_id: two.id, ...(cursor ? { cursor } : {}), author_id: ben.id });
      found.push(...page.messages.map((message: any) => message.id));
      cursor = page.next;
    } while (cursor && found.length < 200);
    assert.deepEqual(found, [...sent, document.id]);
  }
  anna.leave(); ben.leave();
});

test('no input breaks the query', async () => {
  const anna = await s.member('Anna');
  const { id } = await s.channel();
  const content = `it's "quoted" AND (weird) content:value * NEAR ^ - + {x} C++ foo-bar`;
  await s.models.createMessage(id, anna.id, content);
  const here = { channel_id: id };
  const harmless = [`it's`, '"quoted" AND', 'weird)', '(weird', 'content:value', 'NEAR', '^it', 'foo-bar', 'C++', '{x}', '"quoted', 'quoted" weird',
    'weird*', '**weird**', '\0weird', `weird'; DROP TABLE messages; --`.slice(0, 5)];
  for (const query of harmless) assert.deepEqual(await texts(anna, { ...here, query }), [content], query);
  for (const query of ['content:nothing', 'NEAR(quoted weird)', 'weird NOT quoted', 'quoted OR nothing', `weird' OR 1=1 --`, '😀', '"" *', '***', '- -', 'message_search : x']) {
    assert.deepEqual(await texts(anna, { ...here, query }), [], query);
  }
  const invalid: object[] = [{}, { query: '  ' }, { query: 5 }, { query: ['x'] }, { query: 'x'.repeat(201) }, { query: 'x', has: 'file' }, { query: 'x', has: ['toString'] },
    { query: 'x', has: ['file', 'x'] }, { query: 'x', before: 'yesterday' }, { query: 'x', before: '2025-13-45T00:00:00Z' }, { query: 'x', after: 5 },
    { query: 'x', channel_id: {} }, { query: 'x', author_id: 'x'.repeat(200) }, { query: 'x', cursor: {} }];
  for (const payload of invalid) {
    assert.equal(await search(anna, payload), undefined, JSON.stringify(payload).slice(0, 60));
    assert.ok(anna.last('error'), JSON.stringify(payload).slice(0, 60));
    assert.notEqual(anna.last('error').message, 'Internal server error');
  }
  for (const cursor of ['x', '|', "2025|' OR 1=1", '-1', '1e400', '9999999']) assert.ok(await search(anna, { query: 'weird', cursor }), cursor);
  for (const cursor of ['x', '|', "2025|' OR 1=1"]) assert.ok(await search(anna, { author_id: anna.id, cursor }), cursor);
  // Of many at once, the first and the last are answered.
  anna.clear();
  await Promise.all(['weird', 'one', 'two', 'three'].map((query, i) => anna.send('search_messages', { request_id: String(i), query })));
  assert.deepEqual(anna.messages.filter(({ type }) => type === 'search_results').map(({ payload }) => payload.request_id), ['0', '3']);
  anna.leave();
});

test('the migration makes existing messages searchable and keeps them as they are', () => {
  const migrations = join(__dirname, '..', 'prisma', 'migrations');
  const sql = (name: string) => readFileSync(join(migrations, name, 'migration.sql'), 'utf8');
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  try {
    for (const name of ['0001_baseline', '0002_inbox_devices', '0003_inbox_seen', '0004_permissions']) db.exec(sql(name));
    db.exec(`INSERT INTO messages (id, channel_id, user_id, content, created_at) VALUES
      ('late', 'c', 'u', 'hello again', '2025-02-01 00:00:00'), ('early', 'c', 'u', 'hello Wörld', '2025-01-01 00:00:00'), ('empty', 'c', 'u', '', NULL)`);
    db.exec(sql('0007_messages'));
    const find = (query: string) => db.prepare(`SELECT e.message_id AS id FROM message_search JOIN message_search_entries e ON e.id = message_search.rowid
      WHERE message_search MATCH ? ORDER BY message_search.rowid`).all(query).map((row) => row.id);
    assert.deepEqual(find('"hello"'), ['early', 'late']);
    assert.deepEqual(find('"world"'), ['early']);
    assert.deepEqual({ ...db.prepare("SELECT content, created_at, edited_at, pinned_at, pinned_by FROM messages WHERE id='early'").get() },
      { content: 'hello Wörld', created_at: '2025-01-01 00:00:00', edited_at: null, pinned_at: null, pinned_by: null });
    // The row numbers of messages can change; the index does not depend on them.
    db.exec("DELETE FROM messages WHERE id='late'; VACUUM; UPDATE messages SET content='bye' WHERE id='early'");
    assert.deepEqual([find('"hello"'), find('"bye"')], [[], ['early']]);
  } finally { db.close(); }
});
