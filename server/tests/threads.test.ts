import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let settle: () => Promise<void>;
let sql: TestServer['database']['db'];
before(async () => {
  s = await startServer();
  sql = s.database.db;
  settle = (require('../src/ws/features/accessSync') as typeof import('../src/ws/features/accessSync')).syncAccess;
});

type Client = Awaited<ReturnType<TestServer['member']>>;
/** A member whose app knows threads, unless it is an old one. */
const join_ = async (name: string, threads = true): Promise<Client> => {
  const client = await s.member(name);
  await client.send('get_channels', threads ? { threads: true } : undefined);
  return client;
};
const setRules = async (channelId: string, userId: string, allow: string[], deny: string[]) => {
  await s.models.setPermissionOverride({ target_type: 'channel', target_id: channelId, subject_type: 'member', subject_id: userId, allow: allow as any, deny: deny as any });
  (require('../src/access') as typeof import('../src/access')).invalidateAccess();
  await settle();
};
const say = async (client: Client, channelId: string, content: string) => {
  await client.send('send_message', { channel_id: channelId, content });
  return client.last('new_message')?.message as { id: string; content: string; channel_id: string };
};
const start = async (client: Client, channelId: string, extra: object = {}) => {
  client.clear();
  await client.send('create_thread', { channel_id: channelId, name: 'A thread', ...extra });
  assert.ok(client.last('thread_created'), JSON.stringify(client.last('error')));
  return client.last('thread_created').thread as { id: string; name: string; parent_id: string; starter_message_id: string | null };
};
/** The error a request gets, or undefined if it works. */
const attempt = async (client: Client, type: string, payload: object): Promise<string | undefined> => {
  client.clear();
  await client.send(type, payload);
  return client.last('error')?.message;
};
const types = (client: Client) => client.messages.map(({ type }) => type);
const count = async (query: string, ...params: unknown[]) => (await sql.get<{ n: number }>(query, params))!.n;

test('a thread starts from a message, which shows it, and works like a channel', async () => {
  const [anna, ben, old] = [await join_('Anna'), await join_('Ben'), await join_('Old', false)];
  const { id: channelId } = await s.channel();
  const starter = await say(anna, channelId, 'Who wants pizza?');
  old.clear();
  ben.clear();
  const thread = await start(ben, channelId, { message_id: starter.id, name: '  Pizza   night ' });
  assert.deepEqual([thread.name, thread.parent_id, thread.starter_message_id], ['Pizza night', channelId, starter.id]);
  assert.equal(ben.last('thread_followed').following, true);
  assert.equal(anna.last('thread_updated').thread.id, thread.id);
  assert.equal(await attempt(anna, 'create_thread', { channel_id: channelId, message_id: starter.id, name: 'Again' }), 'This message already has a thread');

  anna.clear();
  const message = await say(anna, thread.id, 'me');
  assert.deepEqual([message.channel_id, message.content], [thread.id, 'me']);
  assert.ok(types(anna).indexOf('thread_followed') < types(anna).indexOf('new_message'), 'the app knows the thread before its message');
  assert.equal(ben.last('new_message').message.id, message.id);
  await ben.send('send_message', { channel_id: thread.id, content: 'me too', reply_to_message_id: message.id });
  assert.equal(anna.last('new_message').message.reply_to_message.id, message.id);
  await ben.send('toggle_message_reaction', { channel_id: thread.id, message_id: message.id, emoji: '👍' });
  assert.equal(anna.last('message_reactions_updated').reactions[0].count, 1);

  await ben.send('get_messages', { channel_id: channelId });
  const shown = ben.last('messages_list').messages.at(-1).thread;
  assert.deepEqual([shown.id, shown.name, shown.message_count, shown.archived], [thread.id, 'Pizza night', 2, false]);
  await ben.send('get_messages', { channel_id: thread.id });
  assert.deepEqual(ben.last('messages_list').messages.map((entry: any) => entry.content), ['me', 'me too']);
  assert.ok(old.messages.every(({ payload }) => !JSON.stringify(payload).includes(thread.id)), 'older apps hear nothing of threads');

  await ben.send('delete_message', { channel_id: channelId, message_id: starter.id });
  assert.equal((await s.models.getThread(thread.id))?.starter_message_id, starter.id, 'only the author or a moderator can');
  await anna.send('delete_message', { channel_id: channelId, message_id: starter.id });
  assert.equal((await s.models.getThread(thread.id))?.starter_message_id, null, 'the thread stays');
});

test('threads have the rights of their channel, at every moment', async () => {
  const [anna, ben, cleo] = [await join_('Anna2'), await join_('Ben2'), await join_('Cleo2')];
  const { id: channelId } = await s.channel();
  await settle();
  const thread = await start(anna, channelId, { content: 'hello' });
  await ben.send('follow_thread', { thread_id: thread.id, following: true });
  await say(ben, thread.id, 'hi');
  const { id: messageId } = await say(anna, thread.id, 'secret');

  await setRules(channelId, ben.id, [], ['view_channel']);
  assert.equal(ben.last('channel_deleted').channel_id, channelId, 'the app drops the threads with it');
  ben.clear();
  await say(anna, thread.id, `<@${ben.id}> can you read this?`);
  await anna.send('update_thread', { thread_id: thread.id, name: 'Renamed' });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(ben.messages, [], 'nothing of the thread arrives');
  for (const [type, payload, answer] of [
    ['get_thread', { thread_id: thread.id }, 'Thread not found'],
    ['update_thread', { thread_id: thread.id, name: 'x' }, 'Thread not found'],
    ['follow_thread', { thread_id: thread.id, following: true }, 'Thread not found'],
    ['delete_thread', { thread_id: thread.id }, 'Thread not found'],
    ['get_threads', { channel_id: channelId }, 'Channel not found'],
    ['create_thread', { channel_id: channelId, name: 'x' }, 'Channel not found'],
    ['send_message', { channel_id: thread.id, content: 'x' }, 'Channel not found'],
    ['toggle_message_reaction', { channel_id: thread.id, message_id: messageId, emoji: '👍' }, 'Message channel not found'],
    ['get_pinned_messages', { channel_id: thread.id }, 'Message channel not found'],
    ['begin_file_upload', { channel_id: thread.id, file_name: 'a.txt', size_bytes: 1 }, 'Channel not found'],
    ['set_notification_settings', { channel_id: thread.id, level: 'none' }, 'Channel not found']
  ] as const) assert.equal(await attempt(ben, type, payload), answer, type);
  await ben.send('get_messages', { channel_id: thread.id });
  assert.deepEqual(ben.last('messages_list').messages, []);
  await ben.send('search_messages', { query: 'secret' });
  assert.deepEqual(ben.last('search_results').messages, []);
  await ben.send('get_thread_names', { ids: [thread.id] });
  assert.deepEqual(ben.last('thread_names').threads, []);
  await ben.send('get_channels', { threads: true });
  assert.ok(!JSON.stringify(ben.last('channels_list')).includes(thread.id));
  assert.equal(await count('SELECT COUNT(*) AS n FROM mention_recipients WHERE user_id = ?', ben.id), 0, 'who cannot see the thread is not mentioned');

  ben.clear();
  await setRules(channelId, ben.id, [], []);
  assert.equal(ben.last('followed_threads').threads[0].id, thread.id, 'with the channel, the followed threads come back');
  assert.ok(ben.last('followed_threads').unreadStates[0].unread);

  // Reading is not writing.
  await setRules(channelId, cleo.id, [], ['send_messages_in_threads']);
  assert.equal(await attempt(cleo, 'send_message', { channel_id: thread.id, content: 'x' }), 'You cannot write in the threads of this channel');
  assert.equal(await attempt(cleo, 'send_message', { channel_id: channelId, content: 'x' }), undefined);
  assert.equal(await attempt(cleo, 'create_thread', { channel_id: channelId, name: 'x', content: 'text' }), 'You cannot write in the threads of this channel');
  await setRules(channelId, cleo.id, [], ['create_threads', 'send_messages']);
  assert.equal(await attempt(cleo, 'create_thread', { channel_id: channelId, name: 'x' }), 'You cannot create threads in this channel');
  assert.equal(await attempt(cleo, 'send_message', { channel_id: thread.id, content: 'x' }), undefined, 'the two rights are independent');
  await setRules(channelId, cleo.id, ['manage_channels'], []);
  for (const type of ['update_channel', 'delete_channel']) {
    assert.match((await attempt(cleo, type, { channel_id: thread.id, name: 'x' }))!, /Insufficient permissions/, 'a thread is no channel to manage');
  }
});

test('the creator renames and archives, others need the right and a higher role', async () => {
  const [anna, ben, mod, boss] = [await join_('Anna3'), await join_('Ben3'), await join_('Mod3'), await join_('Boss3')];
  await s.grant(mod.id, ['manage_threads']);
  await s.grant(boss.id, ['manage_threads', 'view_audit_log']);
  await settle();
  const { id: channelId } = await s.channel();
  const thread = await start(anna, channelId);
  const update = (client: Client, changes: object, id = thread.id) => attempt(client, 'update_thread', { thread_id: id, ...changes });

  assert.equal(await update(anna, { name: 'Better name', auto_archive_minutes: 60 }), undefined);
  assert.equal((await s.models.getThread(thread.id))?.name, 'Better name');
  for (const changes of [{ name: 'x' }, { archived: true }, { auto_archive_minutes: 60 }, { locked: true }, { pinned: true }]) {
    assert.equal(await update(ben, changes), 'You cannot change this thread', JSON.stringify(changes));
  }
  assert.equal(await update(anna, { locked: true }), 'You cannot change this thread');
  assert.equal(await attempt(anna, 'delete_thread', { thread_id: thread.id }), 'You cannot delete this thread');
  for (const [changes, answer] of [
    [{ name: '   ' }, 'A name is required'], [{ name: 'x'.repeat(101) }, 'Names can have up to 100 characters'], [{ name: 5 }, 'A name is required'],
    [{ auto_archive_minutes: 61 }, 'Invalid time for archiving'], [{ archived: 'yes' }, 'Invalid thread settings'], [{ tag_ids: [] }, 'Only posts in forums have tags']
  ] as const) assert.equal(await update(anna, changes), answer);

  assert.equal(await update(anna, { archived: true }), undefined);
  assert.equal(await update(ben, { archived: false }), undefined, 'whoever may write there may open it');
  assert.equal(await update(mod, { locked: true, archived: true }), undefined);
  assert.equal(await attempt(ben, 'send_message', { channel_id: thread.id, content: 'x' }), 'This thread is locked');
  assert.equal(await update(ben, { archived: false }), 'This thread is locked');
  assert.equal(await update(anna, { name: 'Mine' }), 'This thread is locked');
  await say(mod, thread.id, 'opened');
  assert.deepEqual([(await s.models.getThread(thread.id))?.archived, (await s.models.getThread(thread.id))?.locked], [false, true]);
  assert.equal(await update(mod, { locked: false }), undefined);
  assert.equal(await attempt(ben, 'send_message', { channel_id: thread.id, content: 'x' }), undefined);

  const high = await start(boss, channelId);
  assert.equal(await update(mod, { name: 'x' }, high.id), 'You cannot change this thread');
  assert.equal(await attempt(mod, 'delete_thread', { thread_id: high.id }), 'You can only delete threads of members below your highest role');
  assert.equal(await attempt(mod, 'delete_thread', { thread_id: thread.id }), undefined);
  assert.equal(anna.last('thread_deleted').thread_id, thread.id);
  assert.equal(await attempt(anna, 'get_thread', { thread_id: thread.id }), 'Thread not found');

  await boss.send('get_audit_log', {});
  const actions = boss.last('audit_log').entries.filter((entry: any) => entry.target_id === thread.id).map((entry: any) => entry.action);
  assert.deepEqual(actions, ['thread.delete', 'thread.update', 'thread.update']);
  await setRules(channelId, boss.id, [], ['view_channel']);
  await boss.send('get_audit_log', {});
  assert.ok(!JSON.stringify(boss.last('audit_log').entries).includes(thread.id), 'the log tells nothing about threads of hidden channels');
});

test('only followed threads are unread, and following comes with writing or a mention', async () => {
  const [anna, ben, cleo] = [await join_('Anna4'), await join_('Ben4'), await join_('Cleo4')];
  const { id: channelId } = await s.channel();
  const thread = await start(anna, channelId, { content: 'first' });
  const unread = async (client: Client) => {
    await client.send('get_channels', { threads: true });
    const { unreadStates, threads } = client.last('channels_list');
    const state = unreadStates.find((entry: any) => entry.channel_id === thread.id);
    return { listed: threads.some(({ id }: any) => id === thread.id), unread: !!state?.unread, mentions: state?.mention_message_ids.length ?? 0 };
  };
  assert.deepEqual(await unread(ben), { listed: false, unread: false, mentions: 0 });
  await say(anna, thread.id, `<@${ben.id}> look`);
  assert.equal(ben.last('thread_followed').thread.id, thread.id);
  assert.deepEqual(await unread(ben), { listed: true, unread: true, mentions: 1 });
  assert.deepEqual(await unread(cleo), { listed: false, unread: false, mentions: 0 });

  const admin = await join_('Admin4');
  await s.makeAdmin(admin.id);
  await settle();
  await say(admin, thread.id, '@everyone hello');
  assert.deepEqual(await unread(ben), { listed: true, unread: true, mentions: 2 });
  assert.deepEqual(await unread(cleo), { listed: false, unread: false, mentions: 0 }, 'everyone are those who follow');

  const last = await say(anna, thread.id, 'done');
  const { created_at } = (await s.models.getMessageById(last.id))!;
  await ben.send('mark_channel_read', { channel_id: thread.id, last_read_message_id: last.id, last_read_message_created_at: created_at });
  assert.deepEqual(await unread(ben), { listed: true, unread: false, mentions: 0 });
  await cleo.send('mark_channel_read', { channel_id: thread.id, last_read_message_id: last.id, last_read_message_created_at: created_at });
  assert.equal(await count('SELECT COUNT(*) AS n FROM channel_read_states WHERE channel_id = ? AND user_id = ?', thread.id, cleo.id), 0);

  // An archived thread leaves the list, unless something in it is unread.
  await anna.send('update_thread', { thread_id: thread.id, archived: true });
  assert.equal((await unread(ben)).listed, false);
  ben.clear();
  await say(anna, thread.id, 'open again');
  assert.ok(types(ben).indexOf('thread_followed') >= 0 && types(ben).indexOf('thread_followed') < types(ben).indexOf('new_message'), 'the app knows it again before the message');
  await anna.send('update_thread', { thread_id: thread.id, archived: true });
  assert.deepEqual(await unread(ben), { listed: true, unread: true, mentions: 0 });

  assert.equal(await attempt(ben, 'follow_thread', { thread_id: thread.id, following: false }), undefined);
  assert.equal(ben.last('thread_followed').following, false);
  await say(anna, thread.id, 'more');
  assert.deepEqual(await unread(ben), { listed: false, unread: false, mentions: 0 });
  await cleo.send('follow_thread', { thread_id: thread.id, following: true });
  assert.deepEqual(await unread(cleo), { listed: true, unread: false, mentions: 0 }, 'what was there before is read');
});

test('threads are archived after their time without messages, also over a restart', async () => {
  const { archiveIdleThreads, getThread } = s.models;
  const anna = await join_('Anna5');
  const { id: channelId } = await s.channel();
  const hour = await start(anna, channelId, { auto_archive_minutes: 60 });
  const week = await start(anna, channelId, { auto_archive_minutes: 10080 });
  const now = Date.now();
  assert.ok(!(await archiveIdleThreads(now + 59 * 60_000)).includes(hour.id));
  const archived = await archiveIdleThreads(now + 61 * 60_000);
  assert.deepEqual([archived.includes(hour.id), archived.includes(week.id)], [true, false]);
  assert.ok((await archiveIdleThreads(now + 8 * 24 * 3_600_000)).includes(week.id));
  assert.equal((await getThread(hour.id))?.archived, true);
  await say(anna, hour.id, 'still here');
  assert.equal((await getThread(hour.id))?.archived, false);

  await anna.send('get_threads', { channel_id: channelId, archived: true });
  assert.deepEqual(anna.last('threads_page').threads.map(({ id }: any) => id), [week.id]);
  assert.deepEqual(anna.last('threads_page').following, [week.id]);
});

test('files of a thread lie with it, and everything goes with its channel', async () => {
  const [anna, ben] = [await join_('Anna6'), await join_('Ben6')];
  await s.makeAdmin(ben.id);
  await settle();
  const { id: channelId } = await s.channel();
  const upload = await s.upload(anna, channelId, 'x.txt', 'data');
  assert.equal(await attempt(ben, 'create_thread', { channel_id: channelId, name: 'x', upload_ids: [upload] }), 'Upload session not found', 'uploads belong to who made them');
  const thread = await start(anna, channelId, { upload_ids: [upload] });
  const { attachments } = anna.last('new_message').message;
  const file = join(s.directory, 'files', thread.id, attachments[0].storage_name);
  assert.ok(existsSync(file));
  const more = await s.upload(anna, thread.id, 'y.txt', 'more');
  await anna.send('complete_file_upload', { upload_id: more, content: `with text <@${ben.id}>` });
  await anna.send('set_notification_settings', { channel_id: thread.id, level: 'mentions' });
  await sql.run('INSERT INTO channel_slowmode (channel_id, user_id, posted_at) VALUES (?, ?, 1)', [thread.id, anna.id]);

  ben.clear();
  await ben.send('delete_channel', { channel_id: channelId });
  assert.equal(ben.last('error'), undefined);
  for (const [table, column] of [['threads', 'channel_id'], ['channels', 'id'], ['messages', 'channel_id'], ['thread_followers', 'thread_id'], ['channel_read_states', 'channel_id'],
    ['channel_slowmode', 'channel_id'], ['mention_recipients', 'channel_id'], ['notification_settings', 'channel_id']] as const) {
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, thread.id), 0, table);
  }
  for (let i = 0; existsSync(file) && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(!existsSync(file));
  assert.equal(await attempt(anna, 'get_thread', { thread_id: thread.id }), 'Thread not found');
});

test('threads do not get into the way of channels', async () => {
  const { getChannels, getNextChannelPosition } = s.models;
  const anna = await join_('Anna7');
  await s.makeAdmin(anna.id);
  await settle();
  const category = await s.models.createCategory('Empty soon', 5);
  const { id } = await s.channel('text', category.id);
  const position = await getNextChannelPosition(null);
  const thread = await start(anna, id);
  assert.equal(await getNextChannelPosition(null), position);
  assert.ok(!(await getChannels()).some((channel) => channel.id === thread.id || channel.type === 'thread'));
  assert.match((await attempt(anna, 'reorder_channels', { channels: [{ id: thread.id, position: 0, category_id: null }] }))!, /not found/);
  for (const type of ['voice', 'folder', 'rss', 'drive'] as const) {
    assert.equal(await attempt(anna, 'create_thread', { channel_id: (await s.channel(type)).id, name: 'x' }), 'There are no threads in this channel');
  }
  assert.equal(await attempt(anna, 'create_thread', { channel_id: thread.id, name: 'x' }), 'There are no threads in this channel', 'no threads in threads');
  assert.equal(await attempt(anna, 'create_channel', { name: 'x', type: 'thread' }), 'Invalid channel type');
  await anna.send('delete_channel', { channel_id: id });
  assert.equal(await attempt(anna, 'delete_category', { category_id: category.id }), undefined);
});

test('search finds messages in threads and names them, but not for older apps', async () => {
  const [anna, old] = [await join_('Anna8'), await join_('Old8', false)];
  const { id: channelId } = await s.channel();
  const thread = await start(anna, channelId, { content: 'rhubarb cake' });
  const search = async (client: Client, extra: object = {}) => {
    await client.send('search_messages', { query: 'rhubarb', ...extra });
    return client.last('search_results');
  };
  const found = await search(anna);
  assert.deepEqual([found.messages[0].channel_id, found.threads[0].name], [thread.id, 'A thread']);
  assert.equal((await search(anna, { channel_id: channelId })).messages.length, 1);
  assert.equal((await search(anna, { channel_id: thread.id })).messages.length, 1);
  assert.equal((await search(old)).messages.length, 0);
  assert.equal((await search(old, { channel_id: thread.id })).messages.length, 0);
});

test('slowmode counts in each thread, and nobody can create threads without end', async () => {
  const anna = await join_('Anna9');
  const { id: channelId } = await s.channel();
  await s.models.updateChannel(channelId, { slowmode_seconds: 60 });
  await settle();
  const thread = await start(anna, channelId);
  assert.equal(await attempt(anna, 'send_message', { channel_id: thread.id, content: 'one' }), undefined);
  assert.match((await attempt(anna, 'send_message', { channel_id: thread.id, content: 'two' }))!, /^Slowmode is on/);
  assert.equal(await attempt(anna, 'create_thread', { channel_id: channelId, name: 'x', content: 'text' }), undefined);
  assert.match((await attempt(anna, 'create_thread', { channel_id: channelId, name: 'x', content: 'text' }))!, /^Slowmode is on/);
  for (let i = 0; i < 8; i++) await start(anna, channelId);
  assert.match((await attempt(anna, 'create_thread', { channel_id: channelId, name: 'x' }))!, /^You created many threads/);
});

test('nonsense gets an answer and changes nothing', async () => {
  const anna = await join_('Anna10');
  const { id: channelId } = await s.channel();
  const before = await count('SELECT COUNT(*) AS n FROM threads');
  for (const type of ['create_thread', 'update_thread', 'delete_thread', 'follow_thread', 'get_thread', 'get_threads', 'get_thread_names', 'update_forum']) {
    for (const payload of [undefined, null, 5, 'x', [], {}, { channel_id: {}, thread_id: [], ids: 'x', name: {}, following: 1 }, { channel_id: channelId, message_id: {}, upload_ids: 'x', search: 5, cursor: {} }]) {
      anna.clear();
      await anna.send(type, payload);
      const { message } = anna.last('error') ?? {};
      assert.ok(message && !/^(Failed|Internal)/.test(message), `${type} ${JSON.stringify(payload)}: ${message}`);
    }
  }
  assert.equal(await count('SELECT COUNT(*) AS n FROM threads'), before);
});
