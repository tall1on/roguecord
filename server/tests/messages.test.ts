import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import type { AuditEntry } from '../src/audit';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let audit: AuditEntry[];
let invalidate: () => void;
before(async () => {
  s = await startServer();
  (require('../src/audit') as typeof import('../src/audit')).setAuditWriter(async (entry) => { audit.push(entry); });
  invalidate = (require('../src/access') as typeof import('../src/access')).invalidateAccess;
  audit = [];
});

type Client = Awaited<ReturnType<TestServer['member']>>;
const send = async (client: Client, channelId: string, content: string, extra: object = {}) => {
  await client.send('send_message', { channel_id: channelId, content, ...extra });
  return client.last('new_message').message as { id: string; content: string; created_at: string };
};
const deny = async (channelId: string, userId: string, permissions: string[]) => {
  await s.models.setPermissionOverride({ target_type: 'channel', target_id: channelId, subject_type: 'member', subject_id: userId, allow: [], deny: permissions as any });
  invalidate();
  await (require('../src/ws/features/accessSync') as typeof import('../src/ws/features/accessSync')).syncAccess();
};
const lastError = (client: Client) => client.last('error')?.message as string | undefined;
const count = async (sql: string, ...params: unknown[]) => (await s.database.db.get<{ n: number }>(sql, params))!.n;

test('authors edit their own messages, and only while they may write there', async () => {
  const [anna, ben, mod] = [await s.member('Anna'), await s.member('Ben'), await s.member('Mod')];
  await s.makeAdmin(mod.id);
  const { id } = await s.channel();
  const message = await send(anna, id, 'first https://example.com/a');
  const reply = await send(ben, id, 'an answer', { reply_to_message_id: message.id });
  const edit = (client: Client, content: unknown, messageId = message.id, channelId = id) => {
    client.clear();
    return client.send('edit_message', { channel_id: channelId, message_id: messageId, content });
  };

  await edit(mod, 'by an admin');
  assert.match(lastError(mod)!, /only edit your own/);
  ben.clear();
  await edit(anna, '  second https://example.com/b  ');
  const seen = ben.last('message_updated').message;
  assert.equal(seen.content, 'second https://example.com/b');
  assert.deepEqual(seen.embeds.map((embed: any) => embed.url), ['https://example.com/b']);
  assert.match(seen.edited_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(anna.last('message_edit_success').message_id, message.id);

  await ben.send('get_messages', { channel_id: id });
  const listed = ben.last('messages_list').messages;
  assert.equal(listed.find((entry: any) => entry.id === reply.id).reply_to_message.content, 'second https://example.com/b');
  assert.equal(listed.find((entry: any) => entry.id === reply.id).edited_at, null);

  // The same text is no edit.
  ben.clear();
  await edit(anna, 'second https://example.com/b');
  assert.equal(ben.last('message_updated'), undefined);
  assert.ok(anna.last('message_edit_success'));

  for (const nonsense of ['', '   ', null, 5, { a: 1 }, ['x'], 'x'.repeat(10_001)]) {
    await edit(anna, nonsense);
    assert.ok(lastError(anna), JSON.stringify(nonsense)?.slice(0, 20));
  }
  const other = await s.channel();
  await edit(anna, 'elsewhere', message.id, other.id);
  assert.equal(lastError(anna), 'Message not found');
  await edit(anna, 'gone', 'nothing');
  assert.equal(lastError(anna), 'Message not found');

  await deny(id, anna.id, ['send_messages']);
  await edit(anna, 'not allowed anymore');
  assert.equal(lastError(anna), 'You cannot write in this channel');
  await deny(id, anna.id, ['view_channel']);
  await edit(anna, 'hidden');
  assert.equal(lastError(anna), 'Message channel not found');
  assert.equal((await s.models.getMessageById(message.id))!.content, 'second https://example.com/b');
  assert.equal(audit.length, 0);
  for (const client of [anna, ben, mod]) client.leave();
});

test('messages with files can lose their text, and too long ones are not sent', async () => {
  const anna = await s.member('Anna');
  const { id } = await s.channel();
  const upload = await s.upload(anna, id, 'a.txt', 'hello');
  await anna.send('complete_file_upload', { upload_id: upload, content: 'look' });
  const { id: messageId } = anna.last('new_message').message;
  await anna.send('edit_message', { channel_id: id, message_id: messageId, content: '' });
  const updated = anna.last('message_updated').message;
  assert.deepEqual([updated.content, updated.attachments.length], ['', 1]);
  assert.ok(updated.attachments[0].url);
  anna.clear();
  await anna.send('send_message', { channel_id: id, content: 'x'.repeat(10_001) });
  assert.match(lastError(anna)!, /at most 10,000 characters/);
  assert.equal(anna.last('new_message'), undefined);
  anna.leave();
});

test('pins need the permission, have a limit and reach everybody who sees the channel', async () => {
  const [anna, ben, mod, blind] = [await s.member('Anna'), await s.member('Ben'), await s.member('Mod'), await s.member('Blind')];
  await s.grant(mod.id, ['manage_messages']);
  const { id } = await s.channel();
  await deny(id, blind.id, ['view_channel']);
  const message = await send(anna, id, 'important');
  const pin = (client: Client, messageId: string, pinned: unknown = true) => {
    client.clear();
    return client.send('set_message_pinned', { channel_id: id, message_id: messageId, pinned });
  };
  audit = [];
  await pin(anna, message.id);
  assert.match(lastError(anna)!, /Insufficient permissions/);
  await pin(blind, message.id);
  assert.equal(lastError(blind), 'Message channel not found');
  await pin(mod, message.id, 'yes');
  assert.match(lastError(mod)!, /Invalid/);
  assert.equal(audit.length, 0);

  ben.clear(); blind.clear();
  await pin(mod, message.id);
  assert.equal(ben.last('message_pin_updated').message_id, message.id);
  assert.ok(ben.last('message_pin_updated').pinned_at);
  assert.equal(blind.last('message_pin_updated'), undefined);
  assert.deepEqual(audit.map(({ action, actorId, targetId, targetName }) => [action, actorId, targetId, targetName]), [['message.pin', mod.id, message.id, 'Anna']]);
  // Again changes nothing.
  ben.clear();
  await pin(mod, message.id);
  assert.ok(mod.last('message_pin_success'));
  assert.equal(ben.last('message_pin_updated'), undefined);

  await ben.send('get_pinned_messages', { channel_id: id });
  assert.deepEqual(ben.last('pinned_messages').messages.map((entry: any) => entry.content), ['important']);
  await blind.send('get_pinned_messages', { channel_id: id });
  assert.equal(lastError(blind), 'Message channel not found');
  await deny(id, ben.id, ['read_message_history']);
  ben.clear();
  await ben.send('get_pinned_messages', { channel_id: id });
  assert.ok(lastError(ben));
  assert.equal(ben.last('pinned_messages'), undefined);

  const more = [];
  for (let i = 0; i < 50; i++) more.push((await s.models.createMessage(id, anna.id, `pin ${i}`)).id);
  for (const messageId of more.slice(0, 49)) await pin(mod, messageId);
  assert.equal(lastError(mod), undefined);
  await pin(mod, more[49]!);
  assert.match(lastError(mod)!, /at most 50 pinned/);
  await pin(mod, message.id, false);
  await pin(mod, more[49]!);
  assert.equal(lastError(mod), undefined);
  assert.equal(await count('SELECT COUNT(*) AS n FROM messages WHERE channel_id=? AND pinned_at IS NOT NULL', id), 50);
  // The room of a deleted message is free again.
  await anna.send('delete_message', { channel_id: id, message_id: more[0] });
  await pin(mod, message.id);
  assert.equal(lastError(mod), undefined);
  for (const client of [anna, ben, mod, blind]) client.leave();
});

test('history can be opened around a message and continues in both directions', async () => {
  const [anna, ben] = [await s.member('Anna'), await s.member('Ben')];
  const { id } = await s.channel();
  const sent: string[] = [];
  for (let i = 0; i < 120; i++) sent.push((await s.models.createMessage(id, anna.id, String(i))).id);
  // Many share a second, as after an import.
  await s.database.db.run("UPDATE messages SET created_at = datetime('2026-01-01', '+' || (CAST(content AS INTEGER) / 40) || ' seconds') WHERE channel_id = ?", [id]);
  const get = async (payload: object = {}) => {
    ben.clear();
    await ben.send('get_messages', { channel_id: id, ...payload });
    return ben.last('messages_list');
  };
  const ids = (page: any) => page.messages.map((entry: any) => entry.id);

  const middle = await get({ around_id: sent[60] });
  assert.deepEqual(ids(middle), sent.slice(35, 86));
  assert.deepEqual([middle.has_more, middle.has_newer, middle.is_older_page, middle.request_around_id], [true, true, false, sent[60]]);
  const newer = await get({ after_created_at: middle.after_created_at, after_id: middle.after_id });
  assert.deepEqual(ids(newer), sent.slice(86, 111));
  assert.deepEqual([newer.has_more, newer.has_newer, newer.request_after_id], [null, true, sent[85]]);
  const last = await get({ after_created_at: newer.after_created_at, after_id: newer.after_id });
  assert.deepEqual(ids(last), sent.slice(111));
  assert.equal(last.has_newer, false);
  const older = await get({ before_created_at: middle.before_created_at, before_id: middle.before_id });
  assert.deepEqual(ids(older), sent.slice(10, 35));
  assert.deepEqual([older.has_more, older.has_newer, older.is_older_page], [true, null, true]);
  const newest = await get();
  assert.deepEqual(ids(newest), sent.slice(95));
  assert.equal(newest.has_newer, false);
  assert.deepEqual(ids(await get({ around_id: sent[0] })), sent.slice(0, 26));

  const elsewhere = await s.channel();
  for (const payload of [{ around_id: 'nothing' }, { channel_id: elsewhere.id, around_id: sent[3] }]) {
    assert.equal(await get(payload), undefined);
    assert.equal(lastError(ben), 'Message not found');
  }
  await deny(id, ben.id, ['read_message_history']);
  assert.equal(await get({ around_id: sent[60] }), undefined);
  assert.equal(lastError(ben), 'Message not found');
  assert.deepEqual(ids(await get({ after_created_at: '2025-01-01', after_id: 'x' })), []);
  anna.leave(); ben.leave();
});

test('typing reaches who can see the channel, from who may write there, and not too often', async () => {
  const [anna, ben, blind] = [await s.member('Anna'), await s.member('Ben'), await s.member('Blind')];
  const [one, two] = [await s.channel(), await s.channel()];
  await deny(one.id, blind.id, ['view_channel']);
  await deny(two.id, ben.id, ['send_messages']);
  const typing = async (client: Client, channelId: unknown) => {
    for (const each of [anna, ben, blind]) each.clear();
    await client.send('typing', { channel_id: channelId });
    return [anna, ben, blind].map((each) => each.last('user_typing')?.user_id);
  };
  assert.deepEqual(await typing(anna, one.id), [anna.id, anna.id, undefined]);
  assert.deepEqual(await typing(anna, one.id), [undefined, undefined, undefined]);
  assert.deepEqual(await typing(ben, two.id), [undefined, undefined, undefined]);
  assert.deepEqual(await typing(blind, one.id), [undefined, undefined, undefined]);
  for (const nonsense of [null, 5, {}, 'nothing']) assert.deepEqual(await typing(blind, nonsense), [undefined, undefined, undefined]);
  assert.equal(lastError(blind), undefined);
  // Somebody who looks offline stays that way.
  const shy = await s.member('Shy');
  await shy.send('set_presence', { status: 'invisible' });
  assert.deepEqual(await typing(shy, two.id), [undefined, undefined, undefined]);
  for (const client of [anna, ben, blind, shy]) client.leave();
});

test('bulk deletion follows the hierarchy, removes files and is one event', async () => {
  const [anna, ben, mod, boss] = [await s.member('Anna'), await s.member('Ben'), await s.member('Mod'), await s.member('Boss')];
  await s.grant(mod.id, ['manage_messages']);
  await s.grant(boss.id, ['manage_messages']);
  const { id } = await s.channel();
  const elsewhere = await s.channel();
  const add = async (client: Client, content: string, channelId = id) => (await s.models.createMessage(channelId, client.id, content)).id;
  const remove = (client: Client, payload: object) => {
    for (const each of [anna, ben, mod, boss]) each.clear();
    return client.send('bulk_delete_messages', { channel_id: id, ...payload });
  };
  audit = [];
  const upload = await s.upload(anna, id, 'a.txt', 'hello');
  await anna.send('complete_file_upload', { upload_id: upload, content: 'file' });
  const fileId = anna.last('new_message').message.id;
  const [{ storage_name }] = await s.database.db.all<{ storage_name: string }>('SELECT storage_name FROM message_attachments WHERE message_id=?', [fileId]);
  const path = join(s.directory, 'files', id, storage_name);
  assert.ok(existsSync(path));

  await remove(anna, { message_ids: [fileId] });
  assert.match(lastError(anna)!, /Insufficient permissions/);
  const nonsense: object[] = [{}, { message_ids: [] }, { message_ids: 'all' }, { message_ids: [5] }, { message_ids: Array(201).fill('x') }, { count: 0 }, { count: 1.5 },
    { count: 1001 }, { count: '5' }, { user_id: 5 }, { user_id: anna.id, within_hours: -1 }, { within_hours: 5 }, { message_ids: [fileId], count: 5 }];
  for (const payload of nonsense) {
    await remove(mod, payload);
    assert.equal(lastError(mod), 'Invalid delete payload', JSON.stringify(payload).slice(0, 60));
  }

  const [a, b, c, own] = [await add(anna, 'a'), await add(ben, 'b'), await add(boss, 'c'), await add(mod, 'own')];
  const foreign = await add(anna, 'elsewhere', elsewhere.id);
  await remove(mod, { message_ids: [c] });
  assert.match(lastError(mod)!, /below your highest role/);
  await remove(mod, { message_ids: [fileId, a, b, c, own, foreign, 'nothing', a] });
  assert.deepEqual(mod.last('bulk_delete_success'), { channel_id: id, deleted: 4, skipped: 1, more: false });
  const events = ben.messages.filter(({ type }) => type === 'messages_deleted' || type === 'message_deleted');
  assert.equal(events.length, 1);
  assert.deepEqual([...events[0].payload.message_ids].sort(), [fileId, a, b, own].sort());
  assert.deepEqual((await s.database.db.all<{ id: string }>('SELECT id FROM messages WHERE id IN (?, ?)', [c, foreign])).length, 2);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(!existsSync(path));
  assert.equal(await count('SELECT COUNT(*) AS n FROM message_attachments WHERE message_id=?', fileId), 0);
  assert.deepEqual(audit.map(({ action, targetId, details }) => [action, targetId, details!.count, details!.files]), [['message.bulk_delete', id, 4, 1]]);

  // The last ones, without those of the boss.
  for (let i = 0; i < 6; i++) await add(i % 2 ? anna : boss, `more ${i}`);
  await remove(mod, { count: 4 });
  assert.deepEqual([mod.last('bulk_delete_success').deleted, mod.last('bulk_delete_success').skipped], [2, 2]);

  // One member, within a time.
  const old = await add(anna, 'old');
  await s.database.db.run("UPDATE messages SET created_at = datetime('now', '-5 hours') WHERE id = ?", [old]);
  const others = await add(ben, 'stays');
  await add(anna, 'recent');
  await remove(mod, { user_id: anna.id, within_hours: 2 });
  assert.equal(mod.last('bulk_delete_success').deleted, 2);
  assert.ok(await s.models.getMessageById(old));
  await remove(mod, { user_id: anna.id });
  assert.equal(mod.last('bulk_delete_success').deleted, 1);
  assert.ok(await s.models.getMessageById(others));
  assert.ok(await s.models.getMessageById(foreign));
  await remove(mod, { user_id: anna.id });
  assert.equal(mod.last('bulk_delete_success').deleted, 0);
  assert.equal(anna.last('messages_deleted'), undefined);

  // A single deletion by a moderator is noted, an own one is not.
  audit = [];
  await mod.send('delete_message', { channel_id: id, message_id: others });
  await anna.send('delete_message', { channel_id: elsewhere.id, message_id: foreign });
  assert.deepEqual(audit.map(({ action, targetName }) => [action, targetName]), [['message.delete', 'Ben']]);
  for (const client of [anna, ben, mod, boss]) client.leave();
});

test('a hidden channel looks like a missing one in every request about messages', async () => {
  const [anna, blind] = [await s.member('Anna'), await s.member('Blind')];
  const { id } = await s.channel();
  const message = await send(anna, id, 'secret');
  await deny(id, blind.id, ['view_channel']);
  const requests: [string, object][] = [
    ['edit_message', { content: 'x' }], ['delete_message', {}], ['set_message_pinned', { pinned: true }], ['get_pinned_messages', {}],
    ['toggle_message_reaction', { emoji: '👍' }], ['bulk_delete_messages', { count: 5 }]
  ];
  for (const [type, payload] of requests) {
    const answers = [];
    for (const [channelId, messageId] of [[id, message.id], [id, 'nothing'], ['nothing', message.id]]) {
      blind.clear();
      await blind.send(type, { channel_id: channelId, message_id: messageId, ...payload });
      answers.push(JSON.stringify(blind.messages));
    }
    assert.equal(new Set(answers).size, 1, `${type}: ${answers.join('\n')}`);
  }
  anna.leave(); blind.leave();
});
