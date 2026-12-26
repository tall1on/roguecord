import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import type { Room } from '../src/mediasoup';
import type { ClientConnection } from '../src/ws/connectionManager';

// Registered while the file loads: inside a before hook it would run as soon as that hook ends.
let stop: (() => Promise<void>) | undefined;
after(() => stop?.());

/**
 * A real server with an empty database, driven through its message handlers. Each test file runs in its own
 * process, so this can be used once per file. The data directory has to be set before anything loads the database,
 * which is why the modules are required here and not imported.
 */
export async function startServer() {
  const directory = mkdtempSync(join(tmpdir(), 'roguecord-server-'));
  process.env.ROGUECORD_DATA_DIR = directory;
  const database = require('../src/db') as typeof import('../src/db');
  await database.databaseReady();
  const models = require('../src/models') as typeof import('../src/models');
  const handlers = require('../src/ws/handlers') as typeof import('../src/ws/handlers');
  const { rooms } = require('../src/mediasoup') as typeof import('../src/mediasoup');
  const { connectionManager } = require('../src/ws/connectionManager') as typeof import('../src/ws/connectionManager');
  const serverId = (await models.getServer())!.id;
  stop = async () => {
    // Clients that left just now still have queries waiting.
    for (let i = 0; i < 20; i++) {
      await database.db.get('SELECT 1');
      await new Promise((resolve) => setImmediate(resolve));
    }
    await database.prisma.$disconnect();
    rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  };

  function connect(ip = '192.0.2.1') {
    const messages: any[] = [];
    const client = connectionManager.addClient({
      readyState: 1, send: (text: string) => messages.push(JSON.parse(text)), close() { this.readyState = 3; }
    } as any, ip) as ClientConnection;
    return {
      client, messages,
      send: (type: string, payload: unknown) => handlers.handleMessage(client, JSON.stringify({ type, payload })),
      last: (type: string) => messages.filter(message => message.type === type).at(-1)?.payload,
      /** Forgets what was received so far. */
      clear: () => { messages.length = 0; },
      leave: () => {
        connectionManager.removeClient(client);
        handlers.handleClientDisconnect(client);
      }
    };
  }

  /** Signs in, which creates the account. */
  async function member(name: string, ip?: string, pair = ml_dsa87.keygen()) {
    const key = 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64');
    const c = connect(ip);
    await c.send('auth:request', { username: name, publicKey: key });
    const { challenge, serverId: id } = c.messages.at(-1).payload;
    const text = JSON.stringify(['roguecord:auth:v2', 'chat.example', id, challenge, key]);
    await c.send('auth:response', { host: 'chat.example', signature: Buffer.from(ml_dsa87.sign(Buffer.from(text), pair.secretKey)).toString('hex') });
    assert.ok(c.last('authenticated'), JSON.stringify(c.messages.at(-1)));
    return { ...c, id: c.client.userId!, pair };
  }

  /** Gives a member one new role with these permissions, above all roles created before. */
  const grant = async (userId: string, permissions: string[]) => {
    const role = await models.createServerRole({ serverId, name: permissions.join() || 'empty', color: null, permissions });
    await models.setUserServerRoles(serverId, userId, [role.id]);
    return role;
  };
  const makeAdmin = async (userId: string) => {
    const role = (await models.getServerRoles(serverId)).find(({ key }) => key === 'admin')!;
    await models.setUserServerRoles(serverId, userId, [role.id]);
  };
  const channel = (type: 'text' | 'voice' | 'folder' | 'rss' | 'drive' | 'forum' = 'text', categoryId: string | null = null) =>
    models.createChannel(categoryId, `c-${crypto.randomUUID()}`, type);
  /** A call that needs no media worker. */
  const room = (id: string, type: 'voice' | 'drive' = 'voice') => {
    const created = { id, type, router: { rtpCapabilities: {}, close() {} }, peers: new Map() } as unknown as Room;
    rooms.set(id, created);
    return created;
  };

  async function upload(c: ReturnType<typeof connect>, channelId: string, name: string, text: string, kind = 'message_attachment') {
    await c.send('begin_file_upload', { kind, channel_id: channelId, file_name: name, size_bytes: text.length });
    const id = c.last('file_upload_ready').upload_id as string;
    await c.send('upload_file_chunk', { upload_id: id, offset: 0, data_base64: Buffer.from(text).toString('base64') });
    return id;
  }

  return { directory, database, models, handlers, rooms, connectionManager, serverId, connect, member, grant, makeAdmin, channel, room, upload };
}

export type TestServer = Awaited<ReturnType<typeof startServer>>;
