import { Prisma, PrismaClient } from '@prisma/client';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { baseline, importLegacy, prismaDir } from './legacyDatabase';
import { ADMIN_ROLE_KEY, ALL_USERS_ROLE_KEY, getDefaultPermissionsForRoleKey } from './permissions';

export const databaseUrl = (file: string) => `file:${file.replaceAll('\\', '/')}`;

async function deploy(file: string) {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  let legacy = false;
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    legacy = tables.length > 0 && !tables.some(row => row.name === '_prisma_migrations');
    if (legacy) {
      if (!tables.some(row => ['servers','users','channels'].includes(String(row.name)))) {
        throw new Error('Unrecognized SQLite database; refusing to baseline it');
      }
      const backup = `${file}.pre-prisma-${Date.now()}.bak`;
      db.prepare('VACUUM INTO ?').run(backup);
      console.log(`Pre-Prisma backup: ${backup}`);
      importLegacy(db);
    }
  } finally { db.close(); }

  const cli = join(require.resolve('prisma/package.json'), '..', 'build', 'index.js');
  const migrate = (...args: string[]) => promisify(execFile)(process.execPath,
    [cli, 'migrate', ...args, '--schema', join(prismaDir, 'schema.prisma')], {
      cwd: join(prismaDir, '..'), env: { ...process.env, DATABASE_URL: databaseUrl(file) }
    });
  if (legacy) await migrate('resolve', '--applied', baseline);
  await migrate('deploy');
}

export async function normalizePositions(tx: Prisma.TransactionClient, serverId?: string) {
  await tx.server_roles.updateMany({ where: { server_id: serverId, key: ALL_USERS_ROLE_KEY }, data: { position: 0 } });
  await tx.server_roles.updateMany({ where: { server_id: serverId, key: { not: ALL_USERS_ROLE_KEY }, position: { lt: 1 } }, data: { position: 1 } });
  await tx.$executeRaw`UPDATE server_roles SET position = 1 + COALESCE((SELECT MAX(position) FROM server_roles other
    WHERE other.server_id = server_roles.server_id AND other.key != ${ADMIN_ROLE_KEY}),0)
    WHERE key = ${ADMIN_ROLE_KEY} ${serverId ? Prisma.sql`AND server_id = ${serverId}` : Prisma.empty}`;
}

async function seed(tx: Prisma.TransactionClient) {
  const servers = await tx.servers.findMany({ select: { id: true } });
  if (!servers.length) servers.push(await tx.servers.create({ data: { id: randomUUID(), name: 'My Server' }, select: { id: true } }));
  if (!await tx.channels.count()) {
    const id = randomUUID();
    await tx.channels.createMany({ data: [
      { id, name: 'general', type: 'text', position: 0 },
      { id: randomUUID(), name: 'General Voice', type: 'voice', position: 1 }
    ] });
    await tx.servers.updateMany({ where: { welcome_channel_id: null }, data: { welcome_channel_id: id } });
  }
  const legacyRoles = await tx.$queryRaw<{ key: string }[]>`SELECT DISTINCT lower(trim(role)) AS key FROM users
    WHERE lower(trim(role)) IN ('owner','moderator','mod')`;
  const defaults: Record<string, [string, string | null, number]> = {
    all_users: ['User', null, 0], admin: ['Admin', '#c41717', 1], owner: ['Owner', '#f59e0b', 3],
    moderator: ['Moderator', '#3b82f6', 2], mod: ['Mod', '#3b82f6', 1]
  };
  for (const { id } of servers) {
    for (const key of [ALL_USERS_ROLE_KEY, ADMIN_ROLE_KEY, ...legacyRoles.map(r => r.key)]) {
      const [name, color, position] = defaults[key];
      const builtin = key === ADMIN_ROLE_KEY || key === ALL_USERS_ROLE_KEY;
      const permissions = JSON.stringify(getDefaultPermissionsForRoleKey(key));
      await tx.server_roles.upsert({
        where: { server_id_key: { server_id: id, key } },
        create: { id: randomUUID(), server_id: id, key, name, color, position, permissions,
          is_default: Number(builtin), is_deletable: Number(!builtin) },
        // What all members may do is up to the server; admins always may do everything.
        update: builtin ? { name, ...(key === ADMIN_ROLE_KEY ? { permissions } : {}), is_default: 1, is_deletable: 0 } : {}, select: { id: true }
      });
    }
  }
  await normalizePositions(tx);
  await tx.$executeRaw`INSERT OR IGNORE INTO user_server_roles (user_id,server_role_id)
    SELECT u.id,r.id FROM users u JOIN server_roles r ON r.key=${ALL_USERS_ROLE_KEY}
      OR (lower(trim(u.role)) <> 'user' AND r.key=lower(trim(u.role)))`;
}

export async function initializeDatabase(file: string, client: PrismaClient) {
  await deploy(file);
  // Existing deletion and moderation flows retain historical references. Keep the
  // old SQLite connection semantics until those references have deletion policies.
  await client.$executeRawUnsafe('PRAGMA foreign_keys = OFF');
  await client.$transaction(seed, { timeout: 60000 });
}
