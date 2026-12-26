import crypto from 'node:crypto';
import { ensureDefaultRolesForServer } from './roles';
import { tagOf } from './serverTags';
import { dbGet, dbRun } from './store';
import type { TagLook } from '../tags';

// --- Servers ---
export interface Server {
  id: string;
  name: string;
  title: string;
  iconPath: string | null;
  updatedAt?: string | null;
  rulesChannelId?: string;
  welcomeChannelId?: string;
  storageType: 'data_dir' | 's3';
  storageLastError?: string | null;
  storageUpdatedAt?: string | null;
  /** What members can wear to show off this server. */
  tag: TagLook | null;
}

export interface ServerS3Config {
  provider: 'generic_s3' | 'cloudflare_r2';
  providerUrl: string | null;
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  prefix: string | null;
}

export interface ServerStorageSettings {
  serverId: string;
  storageType: 'data_dir' | 's3';
  s3: ServerS3Config | null;
  storageLastError: string | null;
  storageUpdatedAt: string | null;
  storageMigrationStatus: 'idle' | 'running' | 'failed';
  storageMigrationTarget: 'data_dir' | 's3' | null;
  storageMigrationTotal: number;
  storageMigrationDone: number;
  storageMigrationMessage: string | null;
  storageMigrationStartedAt: string | null;
  storageMigrationUpdatedAt: string | null;
}

const mapServerRow = (row: any): Server => ({
  id: row.id,
  name: row.name,
  title: row.title || row.name,
  iconPath: row.icon_path || null,
  updatedAt: row.updated_at || null,
  rulesChannelId: row.rules_channel_id,
  welcomeChannelId: row.welcome_channel_id,
  storageType: row.storage_type === 's3' ? 's3' : 'data_dir',
  storageLastError: row.storage_last_error || null,
  storageUpdatedAt: row.storage_updated_at || null,
  tag: tagOf(row)
});

const mapServerStorageSettings = (row: any): ServerStorageSettings => ({
  serverId: row.id,
  storageType: row.storage_type === 's3' ? 's3' : 'data_dir',
  s3: row.s3_endpoint && row.s3_region && row.s3_bucket && row.s3_access_key && row.s3_secret_key
    ? {
      provider: row.storage_provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
      providerUrl: row.storage_provider_url || null,
      endpoint: row.s3_endpoint,
      region: row.s3_region,
      bucket: row.s3_bucket,
      accessKey: row.s3_access_key,
      secretKey: row.s3_secret_key,
      prefix: row.s3_prefix || null
    }
    : null,
  storageLastError: row.storage_last_error || null,
  storageUpdatedAt: row.storage_updated_at || null,
  storageMigrationStatus: row.storage_migration_status === 'running' || row.storage_migration_status === 'failed'
    ? row.storage_migration_status
    : 'idle',
  storageMigrationTarget: row.storage_migration_target === 's3' || row.storage_migration_target === 'data_dir'
    ? row.storage_migration_target
    : null,
  storageMigrationTotal: Number.isFinite(Number(row.storage_migration_total)) ? Number(row.storage_migration_total) : 0,
  storageMigrationDone: Number.isFinite(Number(row.storage_migration_done)) ? Number(row.storage_migration_done) : 0,
  storageMigrationMessage: row.storage_migration_message || null,
  storageMigrationStartedAt: row.storage_migration_started_at || null,
  storageMigrationUpdatedAt: row.storage_migration_updated_at || null
});

export const getServer = async (): Promise<Server | undefined> => {
  const row = await dbGet<any>('SELECT * FROM servers LIMIT 1');
  if (!row) return undefined;
  return mapServerRow(row);
};

export const createServer = async (name: string, welcomeChannelId?: string): Promise<Server> => {
  const id = crypto.randomUUID();
  await dbRun('INSERT INTO servers (id, name, title, welcome_channel_id) VALUES (?, ?, ?, ?)', [id, name, name, welcomeChannelId]);
  await ensureDefaultRolesForServer(id);
  const row = await dbGet<any>('SELECT * FROM servers WHERE id = ?', [id]);
  return mapServerRow(row);
};

export const updateServerSettings = async (
  id: string,
  title: string,
  rulesChannelId: string | null,
  welcomeChannelId: string | null,
  iconPath?: string | null
): Promise<void> => {
  if (typeof iconPath === 'undefined') {
    await dbRun('UPDATE servers SET title = ?, rules_channel_id = ?, welcome_channel_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [title, rulesChannelId, welcomeChannelId, id]);
    return;
  }

  await dbRun(
    'UPDATE servers SET title = ?, rules_channel_id = ?, welcome_channel_id = ?, icon_path = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [title, rulesChannelId, welcomeChannelId, iconPath, id]
  );
};

export const getServerStorageSettings = async (): Promise<ServerStorageSettings | undefined> => {
  const row = await dbGet<any>('SELECT * FROM servers LIMIT 1');
  if (!row) return undefined;
  return mapServerStorageSettings(row);
};

export const updateServerStorageSettings = async (input: {
  serverId: string;
  storageType: 'data_dir' | 's3';
  storageProvider: 'generic_s3' | 'cloudflare_r2';
  storageProviderUrl: string | null;
  s3Endpoint: string | null;
  s3Region: string | null;
  s3Bucket: string | null;
  s3AccessKey: string | null;
  s3SecretKey: string | null;
  s3Prefix: string | null;
  storageLastError: string | null;
}): Promise<void> => {
  await dbRun(
    `
      UPDATE servers
      SET
        storage_type = ?,
        storage_provider = ?,
        storage_provider_url = ?,
        s3_endpoint = ?,
        s3_region = ?,
        s3_bucket = ?,
        s3_access_key = ?,
        s3_secret_key = ?,
        s3_prefix = ?,
        storage_last_error = ?,
        storage_updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    [
      input.storageType,
      input.storageProvider,
      input.storageProviderUrl,
      input.s3Endpoint,
      input.s3Region,
      input.s3Bucket,
      input.s3AccessKey,
      input.s3SecretKey,
      input.s3Prefix,
      input.storageLastError,
      input.serverId
    ]
  );
};

export const updateServerStorageLastError = async (input: {
  serverId: string;
  storageLastError: string | null;
}): Promise<void> => {
  await dbRun(
    'UPDATE servers SET storage_last_error = ?, storage_updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [input.storageLastError, input.serverId]
  );
};

export const updateServerStorageMigrationState = async (input: {
  serverId: string;
  status: 'idle' | 'running' | 'failed';
  target: 'data_dir' | 's3' | null;
  total: number;
  done: number;
  message: string | null;
  startedAt: string | null;
}): Promise<void> => {
  await dbRun(
    `
      UPDATE servers
      SET
        storage_migration_status = ?,
        storage_migration_target = ?,
        storage_migration_total = ?,
        storage_migration_done = ?,
        storage_migration_message = ?,
        storage_migration_started_at = ?,
        storage_migration_updated_at = CURRENT_TIMESTAMP,
        storage_updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    [
      input.status,
      input.target,
      Math.max(0, Math.floor(input.total)),
      Math.max(0, Math.floor(input.done)),
      input.message,
      input.startedAt,
      input.serverId
    ]
  );
};
