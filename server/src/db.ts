import { PrismaClient } from '@prisma/client';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { databaseUrl, initializeDatabase, normalizePositions } from './database';
import { sqlStore } from './sql';

export const dataDir = resolve(process.env.ROGUECORD_DATA_DIR || join(__dirname, '..', 'data'));
const file = join(dataDir, 'roguecord.db');
export const prisma = new PrismaClient({ datasourceUrl: `${databaseUrl(file)}?connection_limit=1` });
export const db = sqlStore(prisma);
let ready: Promise<void> | undefined;
export function databaseReady() {
  if (!ready) {
    mkdirSync(dataDir, { recursive: true });
    ready = initializeDatabase(file, prisma);
  }
  return ready;
}
export const normalizeStoredServerRolePositions = (serverId?: string) =>
  prisma.$transaction(tx => normalizePositions(tx, serverId));
