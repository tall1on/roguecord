import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let anna: Awaited<ReturnType<TestServer['member']>>;
let ben: typeof anna;
let channelId: string;

before(async () => {
  s = await startServer();
  anna = await s.member('anna');
  ben = await s.member('ben');
  channelId = (await s.channel()).id;
  const { addMessageFilter } = require('../src/messages/filters') as typeof import('../src/messages/filters');
  addMessageFilter(async ({ content, fileNames, isEdit }) =>
    content.includes('badword') || fileNames.includes('bad.txt') ? `refused${isEdit ? ' edit' : ''}` : null);
  s.models.addMessageExtra('note', async (messages) => new Map(messages.filter(({ content }) => content.includes('note')).map(({ id }) => [id, { text: id }])));
});

test('a filter stops sending, uploading and editing, and nothing is stored', async () => {
  ben.clear();
  await anna.send('send_message', { channel_id: channelId, content: 'a badword' });
  assert.equal(anna.last('error').message, 'refused');
  const upload = await s.upload(anna, channelId, 'bad.txt', 'text');
  await anna.send('complete_file_upload', { upload_id: upload, content: '' });
  assert.match(JSON.stringify(anna.messages.at(-1)), /refused/);
  assert.equal(ben.last('new_message'), undefined);
  assert.equal((await s.models.getChannelMessages(channelId)).messages.length, 0);

  await anna.send('send_message', { channel_id: channelId, content: 'fine' });
  const { message } = ben.last('new_message');
  await anna.send('edit_message', { channel_id: channelId, message_id: message.id, content: 'badword' });
  assert.equal(anna.last('error').message, 'refused edit');
  assert.equal((await s.models.getMessageById(message.id))?.content, 'fine');
});

test('extras are in new messages, in changed messages and in the history', async () => {
  await anna.send('send_message', { channel_id: channelId, content: 'my note' });
  const { message } = ben.last('new_message');
  assert.deepEqual(message.note, { text: message.id });
  assert.equal(message.user.id, anna.id);
  await anna.send('edit_message', { channel_id: channelId, message_id: message.id, content: 'another note' });
  assert.deepEqual(ben.last('message_updated').message.note, { text: message.id });
  await anna.send('edit_message', { channel_id: channelId, message_id: message.id, content: 'nothing' });
  assert.equal('note' in ben.last('message_updated').message, false);
  await ben.send('get_messages', { channel_id: channelId });
  assert.deepEqual(ben.last('messages_list').messages.map((entry: any) => [entry.content, 'note' in entry]), [['fine', false], ['nothing', false]]);
});

test('replies and files are complete in the new message', async () => {
  await anna.send('send_message', { channel_id: channelId, content: 'question' });
  const { message: question } = ben.last('new_message');
  const upload = await s.upload(ben, channelId, 'answer.txt', 'text');
  await ben.send('complete_file_upload', { upload_id: upload, content: 'answer', reply_to_message_id: question.id });
  const { message } = anna.last('new_message');
  assert.equal(message.reply_to_message.user.id, anna.id);
  assert.equal(message.attachments[0].original_name, 'answer.txt');
  assert.ok(message.attachments[0].url);
});
