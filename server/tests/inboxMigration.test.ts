import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { databaseUrl, initializeDatabase } from '../src/database';

test('an existing server relays files and calls only after an admin turns that on, a new one right away', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'roguecord dm '));
  const file = join(directory, 'roguecord.db');
  const client = new PrismaClient({ datasourceUrl: `${databaseUrl(file)}?connection_limit=1` });
  t.after(async () => {
    await client.$disconnect();
    rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const settings = async () => {
    const { dm_files, dm_calls, dm_file_size, dm_file_quota, dm_file_days } = await client.servers.findFirstOrThrow();
    return [dm_files, dm_calls, dm_file_size, dm_file_quota, dm_file_days].map(Number);
  };
  await initializeDatabase(file, client);
  assert.deepEqual(await settings(), [1, 1, 25, 250, 30]);

  // As it was before the migration.
  for (const sql of ['DROP TABLE dm_files', ...['dm_files', 'dm_calls', 'dm_file_size', 'dm_file_quota', 'dm_file_days'].map((name) => `ALTER TABLE servers DROP COLUMN ${name}`),
    "DELETE FROM _prisma_migrations WHERE migration_name='0016_dm'"]) await client.$executeRawUnsafe(sql);
  await client.$disconnect();
  await initializeDatabase(file, client);
  assert.deepEqual(await settings(), [0, 0, 25, 250, 30]);
  assert.equal(await client.dm_files.count(), 0);
});
