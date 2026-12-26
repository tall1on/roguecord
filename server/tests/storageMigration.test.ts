import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { S3StorageConfig } from '../src/storage/s3Storage';

const directory = mkdtempSync(join(tmpdir(), 'roguecord-storage-'));
const objects = new Map<string, Buffer>();
let refuse: (method: string, key: string) => boolean = () => false;
let s3: Server;
let config: S3StorageConfig;
let database: typeof import('../src/db');
let models: typeof import('../src/models');
let files: typeof import('../src/storage/localFiles');
let migration: typeof import('../src/storage/storageMigration');
let gate: typeof import('../src/storage/storageGate');
let channelId: string;

before(async () => {
  s3 = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const key = decodeURIComponent(new URL(req.url!, 'http://s3').pathname);
    if (refuse(req.method!, key)) return res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
    if (req.method === 'PUT') objects.set(key, Buffer.concat(chunks));
    if (req.method === 'DELETE') objects.delete(key);
    if (req.method !== 'GET') return res.writeHead(200).end();
    const object = objects.get(key);
    if (!object) return res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>');
    res.writeHead(200).end(object);
  });
  await new Promise<void>(resolve => s3.listen(0, '127.0.0.1', resolve));
  config = {
    provider: 'generic_s3', endpoint: `http://127.0.0.1:${(s3.address() as AddressInfo).port}`,
    region: 'test', bucket: 'bucket', accessKey: 'key', secretKey: 'secret', prefix: 'rc'
  };
  // Plain bodies instead of the SDK's checksum framing.
  process.env.AWS_REQUEST_CHECKSUM_CALCULATION = 'WHEN_REQUIRED';
  process.env.ROGUECORD_DATA_DIR = directory;
  database = require('../src/db');
  await database.databaseReady();
  models = require('../src/models');
  files = require('../src/storage/localFiles');
  migration = require('../src/storage/storageMigration');
  gate = require('../src/storage/storageGate');
  await models.createUser('Uploader', 'key', null, null, null, null, null, null, null, 'uploader');
  channelId = (await models.createChannel(null as any, 'files', 'folder', 5)).id;
});
after(async () => {
  s3.close();
  await database.prisma.$disconnect();
  rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
beforeEach(async () => {
  refuse = () => false;
  objects.clear();
  rmSync(files.ensureChannelFilesDir(channelId), { recursive: true });
  await database.prisma.folder_channel_files.deleteMany();
});

const s3Key = (name: string) => `rc/channels/${channelId}/${name}`;
const objectPath = (name: string) => `/bucket/${s3Key(name)}`;
const localPath = (name: string) => files.resolveSafeStoredFilePath(channelId, name);
async function add(name: string, provider: 'data_dir' | 's3') {
  files.ensureChannelFilesDir(channelId);
  if (provider === 's3') objects.set(objectPath(name), Buffer.from(name));
  else writeFileSync(localPath(name), name);
  await models.createFolderChannelFile({
    channelId, originalName: name, storageName: name, storageProvider: provider,
    storageKey: provider === 's3' ? s3Key(name) : null, mimeType: null, sizeBytes: name.length, uploaderUserId: 'uploader'
  });
}
const move = (target: 'data_dir' | 's3', source: S3StorageConfig | null, destination: S3StorageConfig | null) =>
  migration.runStorageMigration({ target, sourceS3Config: source, targetS3Config: destination, onProgress: async () => {} });
const providers = async () => (await models.getAllFolderChannelFiles()).map(file => file.storage_provider);

test('moves files both ways and removes only the originals it copied', async () => {
  for (const name of ['a.txt', 'b.txt']) await add(name, 'data_dir');
  writeFileSync(localPath('unlisted.txt'), 'keep');
  objects.set(objectPath('unlisted.txt'), Buffer.from('keep'));
  assert.equal((await move('s3', null, config)).done, 2);
  assert.deepEqual(await providers(), ['s3', 's3']);
  assert.equal(objects.get(objectPath('a.txt'))?.toString(), 'a.txt');
  assert.equal(existsSync(localPath('a.txt')), false);
  await move('data_dir', config, null);
  assert.deepEqual(await providers(), ['data_dir', 'data_dir']);
  assert.equal(readFileSync(localPath('b.txt'), 'utf8'), 'b.txt');
  assert.equal(objects.has(objectPath('b.txt')), false);
  assert.ok(existsSync(localPath('unlisted.txt')) && objects.has(objectPath('unlisted.txt')));
});

test('a failed move from S3 leaves every file readable where it was', async () => {
  for (const name of ['a.txt', 'b.txt', 'c.txt']) await add(name, 's3');
  let reads = 0;
  refuse = method => method === 'GET' && ++reads > 2;
  await assert.rejects(move('data_dir', config, null));
  assert.deepEqual(await providers(), ['s3', 's3', 's3']);
  for (const file of await models.getAllFolderChannelFiles()) {
    assert.equal(file.storage_key, s3Key(file.storage_name));
    assert.equal(objects.get(objectPath(file.storage_name))?.toString(), file.storage_name);
    assert.equal(existsSync(localPath(file.storage_name)), false);
  }
});

test('a failed move to S3 keeps local files and cleans up its uploads', async () => {
  for (const name of ['a.txt', 'b.txt', 'c.txt']) await add(name, 'data_dir');
  let writes = 0;
  refuse = method => method === 'PUT' && ++writes > 2;
  await assert.rejects(move('s3', null, config));
  assert.deepEqual(await providers(), ['data_dir', 'data_dir', 'data_dir']);
  for (const name of ['a.txt', 'b.txt', 'c.txt']) assert.equal(readFileSync(localPath(name), 'utf8'), name);
  assert.equal(objects.size, 0);
});

test('a failed change of S3 credentials never deletes the shared objects', async () => {
  for (const name of ['a.txt', 'b.txt']) await add(name, 's3');
  let writes = 0;
  refuse = method => method === 'PUT' && ++writes > 1;
  await assert.rejects(move('s3', config, { ...config, accessKey: 'new' }));
  assert.equal(objects.size, 2);
});

test('a move to S3 that a restart cut off can be repeated', async () => {
  await add('moved.txt', 's3');
  writeFileSync(localPath('moved.txt'), 'moved.txt');
  await add('rest.txt', 'data_dir');
  await move('s3', null, config);
  assert.deepEqual(await providers(), ['s3', 's3']);
  assert.equal(objects.size, 2);
});

test('emoji, stickers and sounds move too, and stay readable', async () => {
  const folder = 'expressions';
  const name = 'party-0123456789abcdef.png';
  files.ensureChannelFilesDir(folder);
  writeFileSync(files.resolveSafeStoredFilePath(folder, name), 'picture');
  assert.equal(await models.addExpression({
    id: 'party', kind: 'emoji', name: 'party', emoji: null, volume: 100, animated: 0, mime_type: 'image/png', size_bytes: 7,
    storage_provider: 'data_dir', storage_key: null, storage_name: name, creator_id: 'uploader'
  }, 10), true);
  await move('s3', null, config);
  assert.equal(objects.get(`/bucket/rc/channels/${folder}/${name}`)?.toString(), 'picture');
  const stored = await models.getExpression('party');
  assert.deepEqual([stored?.storage_provider, stored?.storage_key], ['s3', `rc/channels/${folder}/${name}`]);
  assert.equal(existsSync(files.resolveSafeStoredFilePath(folder, name)), false);
  await move('data_dir', config, null);
  assert.equal(readFileSync(files.resolveSafeStoredFilePath(folder, name), 'utf8'), 'picture');
  assert.equal((await models.getExpression('party'))?.storage_provider, 'data_dir');
  await models.deleteExpression('party');
});

test('moves wait for running uploads and refuse new ones', async () => {
  const order: string[] = [];
  let finishUpload!: () => void;
  const upload = gate.withStorageWrite(async () => {
    await new Promise<void>(resolve => { finishUpload = resolve; });
    order.push('upload');
  });
  const moving = gate.withStorageMove(async () => { order.push('move'); });
  await assert.rejects(gate.withStorageWrite(async () => {}), gate.StorageBusyError);
  await assert.rejects(gate.withStorageMove(async () => {}), gate.StorageBusyError);
  finishUpload();
  await Promise.all([upload, moving]);
  assert.deepEqual(order, ['upload', 'move']);
  await gate.withStorageWrite(async () => { order.push('after'); });
  assert.equal(order.length, 3);
});

test('pictures of events move as well', async () => {
  const name = 'party.png';
  files.ensureChannelFilesDir('event-images');
  writeFileSync(files.resolveSafeStoredFilePath('event-images', name), 'picture');
  await models.createEvent('party', 'uploader', {
    name: 'Party', description: '', channel_id: null, location: 'Here', starts_at: Date.now() + 60_000, ends_at: null, time_zone: 'UTC', recurrence: null, reminder_minutes: null
  }, { image_storage_provider: 'data_dir', image_storage_key: null, image_storage_name: name, image_mime_type: 'image/png' });
  await move('s3', null, config);
  const { image_storage_provider, image_storage_key } = (await models.getEvent('party'))!;
  assert.deepEqual([image_storage_provider, image_storage_key], ['s3', `rc/channels/event-images/${name}`]);
  assert.equal(objects.get(`/bucket/${image_storage_key}`)?.toString(), 'picture');
  await move('data_dir', config, null);
  assert.equal((await models.getEvent('party'))!.image_storage_provider, 'data_dir');
  assert.equal(readFileSync(files.resolveSafeStoredFilePath('event-images', name), 'utf8'), 'picture');
  await models.deleteEvent('party');
});
