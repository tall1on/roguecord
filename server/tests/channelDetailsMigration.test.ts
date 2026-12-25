import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { databaseUrl, initializeDatabase } from '../src/database';

test('channels of an existing server get no topic and no slowmode', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'roguecord details '));
  const file = join(directory, 'roguecord.db');
  const client = new PrismaClient({ datasourceUrl: `${databaseUrl(file)}?connection_limit=1` });
  t.after(async () => {
    await client.$disconnect();
    rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  await initializeDatabase(file, client);
  // As it was before the migration.
  await client.$executeRawUnsafe('ALTER TABLE channels DROP COLUMN topic');
  await client.$executeRawUnsafe('ALTER TABLE channels DROP COLUMN slowmode_seconds');
  await client.$executeRawUnsafe('DROP TABLE channel_slowmode');
  await client.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name = '0005_channel_details'`;
  const before = await client.$queryRaw<Record<string, unknown>[]>`SELECT * FROM channels ORDER BY id`;
  assert.ok(before.length > 0 && !('topic' in before[0]));
  await client.$disconnect();

  await initializeDatabase(file, client);
  const after = await client.$queryRaw<Record<string, unknown>[]>`SELECT * FROM channels ORDER BY id`;
  assert.deepEqual(after.map(({ topic, slowmode_seconds, ...rest }) => [topic, Number(slowmode_seconds), rest]), before.map((row) => [null, 0, row]));
});
