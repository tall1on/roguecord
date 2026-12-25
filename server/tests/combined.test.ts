import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

/** Where features of different modules meet. */
let s: TestServer;
type Member = Awaited<ReturnType<TestServer['member']>>;
before(async () => { s = await startServer(); });

async function attempt(c: Member, type: string, payload: object): Promise<string | undefined> {
  c.clear();
  await c.send(type, payload);
  return c.last('error')?.message;
}

test('slowmode does not keep members from correcting a message', async () => {
  const member = await s.member('Typo');
  const channel = await s.channel('text');
  await s.models.updateChannel(channel.id, { slowmode_seconds: 60 });
  assert.equal(await attempt(member, 'send_message', { channel_id: channel.id, content: 'helo' }), undefined);
  const { id } = member.last('new_message').message;
  assert.match(await attempt(member, 'send_message', { channel_id: channel.id, content: 'again' }) ?? '', /Slowmode/);
  assert.equal(await attempt(member, 'edit_message', { channel_id: channel.id, message_id: id, content: 'hello' }), undefined);
  assert.equal((await s.models.getMessageById(id))!.content, 'hello');
});

test('a timeout ends editing, but not reading and searching', async () => {
  const [admin, member] = [await s.member('Boss'), await s.member('Loud')];
  await s.makeAdmin(admin.id);
  const channel = await s.channel('text');
  await member.send('send_message', { channel_id: channel.id, content: 'pineapple' });
  const { id } = member.last('new_message').message;
  assert.equal(await attempt(admin, 'timeout_member', { targetUserId: member.id, duration_seconds: 600 }), undefined);
  assert.match(await attempt(member, 'edit_message', { channel_id: channel.id, message_id: id, content: 'worse' }) ?? '', /cannot write/);
  assert.equal(await attempt(member, 'search_messages', { query: 'pineapple' }), undefined);
  assert.equal(member.last('search_results').messages.length, 1);
});

test('messages that go with a member disappear for those who see their channel', async () => {
  const [admin, member, other] = [await s.member('Broom'), await s.member('Spammer'), await s.member('Witness')];
  await s.makeAdmin(admin.id);
  const [open, hidden] = [await s.channel('text'), await s.channel('text')];
  const everyone = (await s.models.getServerRoles(s.serverId)).find(({ key }) => key === 'all_users')!.id;
  const ids: string[] = [];
  for (const channel of [open, open, hidden]) {
    await member.send('send_message', { channel_id: channel.id, content: 'buy now' });
    ids.push(member.last('new_message').message.id);
  }
  await s.models.setPermissionOverride({ target_type: 'channel', target_id: hidden.id, subject_type: 'role', subject_id: everyone, allow: [], deny: ['view_channel'] });
  other.clear();
  assert.equal(await attempt(admin, 'kick_member', { targetUserId: member.id, deleteMode: 'all' }), undefined);
  const gone = (c: Member) => c.messages.filter(({ type }) => type === 'messages_deleted').map(({ payload }) => [payload.channel_id, payload.message_ids]);
  assert.deepEqual(gone(other), [[open.id, ids.slice(0, 2)]]);
  assert.deepEqual(gone(admin), [[open.id, ids.slice(0, 2)], [hidden.id, ids.slice(2)]]);
  assert.equal(await s.models.getMessageById(ids[0]!), undefined);
});

test('messages found and pinned carry the nickname of their author', async () => {
  const [admin, member] = [await s.member('Finder'), await s.member('account')];
  await s.makeAdmin(admin.id);
  const channel = await s.channel('text');
  await member.send('send_message', { channel_id: channel.id, content: 'mangosteen' });
  const { id } = member.last('new_message').message;
  await admin.send('set_nickname', { user_id: member.id, nickname: 'Nick' });
  await admin.send('set_message_pinned', { channel_id: channel.id, message_id: id, pinned: true });
  await admin.send('search_messages', { query: 'mangosteen' });
  assert.equal(admin.last('search_results').messages[0].user.username, 'Nick');
  await admin.send('get_pinned_messages', { channel_id: channel.id });
  assert.equal(admin.last('pinned_messages').messages[0].user.username, 'Nick');
});

test('editing a message changes whom it mentions without notifying again', async () => {
  const [author, first, second] = [await s.member('Author'), await s.member('First'), await s.member('Second')];
  const { id } = await s.channel('text');
  await author.send('send_message', { channel_id: id, content: `hello <@${first.id}>` });
  const { message } = author.last('new_message');
  assert.deepEqual(message.mentions.users, [first.id]);

  await author.send('edit_message', { channel_id: id, message_id: message.id, content: `hello <@${second.id}>` });
  assert.deepEqual(second.last('message_updated').message.mentions.users, [second.id]);
  const unread = await Promise.all([first, second].map(async ({ id: userId }) =>
    (await s.models.getChannelUnreadStatesForUser(userId)).find((state) => state.channel_id === id)?.mention_message_ids ?? []));
  assert.deepEqual(unread, [[], []]);

  await second.send('get_messages', { channel_id: id });
  assert.deepEqual(second.last('messages_list').messages.at(-1).mentions.users, [second.id]);
});
