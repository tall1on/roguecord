import { getServerStorageSettings, registerPersistedS3ConfigResolver, updateServerStorageMigrationState } from '../../models';
import type { S3StorageConfig } from '../../storage/s3Storage';
import type { StorageMigrationProgressState, StorageMigrationTarget } from '../../storage/storageMigration';
import { connectionManager } from '../connectionManager';

export type StorageSettingsProvider = 'generic_s3' | 'cloudflare_r2';

export type StorageSettingsInput = {
  enabled?: boolean;
  provider?: StorageSettingsProvider;
  providerUrl?: string;
  endpoint?: string;
  region?: string;
  bucket?: string;
  accessKey?: string;
  secretKey?: string;
  prefix?: string;
};

const sanitizeStoragePrefix = (prefix: string | null | undefined) => {
  const trimmed = (prefix || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : null;
};

const sanitizeS3Endpoint = (endpoint: string) => {
  const trimmed = (endpoint || '').trim();
  if (!trimmed) {
    throw new Error('S3 endpoint is required');
  }
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withProtocol);
  return parsed.origin;
};

const parseHetznerEndpointHost = (endpoint: string): { bucket: string; region: string } | null => {
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    const labels = host.split('.').filter(Boolean);
    if (labels.length < 4) {
      return null;
    }

    const suffix = labels.slice(-2).join('.');
    if (suffix !== 'your-objectstorage.com') {
      return null;
    }

    const region = labels[labels.length - 3];
    const bucket = labels.slice(0, labels.length - 3).join('.');
    if (!region || !bucket) {
      return null;
    }

    return { bucket, region };
  } catch {
    return null;
  }
};

export const normalizeS3Config = (input: {
  provider?: StorageSettingsProvider | null;
  providerUrl?: string | null;
  endpoint?: string | null;
  region?: string | null;
  bucket?: string | null;
  accessKey?: string | null;
  secretKey?: string | null;
  prefix?: string | null;
}): S3StorageConfig => {
  const provider = input.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3';
  const providerUrl = (input.providerUrl || '').trim();
  const rawEndpoint = (input.endpoint || '').trim();
  const endpoint = rawEndpoint ? sanitizeS3Endpoint(rawEndpoint) : '';
  const requestedRegion = (input.region || '').trim();
  const requestedBucket = (input.bucket || '').trim();
  const accessKey = (input.accessKey || '').trim();
  const secretKey = (input.secretKey || '').trim();

  if (provider === 'cloudflare_r2') {
    if (!providerUrl) {
      throw new Error('Cloudflare R2 URL is required');
    }

    return {
      provider,
      providerUrl,
      endpoint,
      region: requestedRegion,
      bucket: requestedBucket,
      accessKey,
      secretKey,
      prefix: sanitizeStoragePrefix(input.prefix)
    };
  }

  const parsedHetzner = parseHetznerEndpointHost(endpoint);
  const region = requestedRegion || parsedHetzner?.region || '';
  const bucket = requestedBucket || parsedHetzner?.bucket || '';

  if ((!requestedRegion || !requestedBucket) && !parsedHetzner) {
    throw new Error('Hetzner endpoint URL must match https://<bucket-name>.<location>.your-objectstorage.com');
  }

  if (parsedHetzner) {
    if (requestedRegion && requestedRegion !== parsedHetzner.region) {
      throw new Error('S3 region does not match endpoint URL location segment');
    }
    if (requestedBucket && requestedBucket !== parsedHetzner.bucket) {
      throw new Error('S3 bucket does not match endpoint URL bucket segment');
    }
  }

  if (!region) {
    throw new Error('S3 region is required');
  }
  if (!bucket) {
    throw new Error('S3 bucket is required');
  }
  if (!accessKey) {
    throw new Error('S3 access key is required');
  }
  if (!secretKey) {
    throw new Error('S3 secret key is required');
  }

  return {
    provider,
    providerUrl: null,
    endpoint,
    region,
    bucket,
    accessKey,
    secretKey,
    prefix: sanitizeStoragePrefix(input.prefix)
  };
};

export const getPersistedS3Config = async (): Promise<S3StorageConfig | null> => {
  const settings = await getServerStorageSettings();
  if (!settings || !settings.s3) {
    return null;
  }

  try {
    return normalizeS3Config(settings.s3);
  } catch {
    return null;
  }
};

registerPersistedS3ConfigResolver(getPersistedS3Config);

export const getStorageRuntimeConfig = async (): Promise<{ storageType: 'data_dir' | 's3'; s3Config: S3StorageConfig | null }> => {
  const settings = await getServerStorageSettings();
  if (!settings || settings.storageType !== 's3') {
    return { storageType: 'data_dir', s3Config: null };
  }

  if (!settings.s3) {
    throw new Error('S3 storage is enabled but configuration is missing');
  }

  return {
    storageType: 's3',
    s3Config: normalizeS3Config(settings.s3)
  };
};

const buildStorageSettingsBasePayload = (
  settings: Awaited<ReturnType<typeof getServerStorageSettings>>
) => ({
  storageType: settings?.storageType || 'data_dir',
  storageLastError: settings?.storageLastError || null,
  migration: {
    status: settings?.storageMigrationStatus || 'idle',
    target: settings?.storageMigrationTarget || null,
    total: settings?.storageMigrationTotal || 0,
    done: settings?.storageMigrationDone || 0,
    message: settings?.storageMigrationMessage || null,
    startedAt: settings?.storageMigrationStartedAt || null,
    updatedAt: settings?.storageMigrationUpdatedAt || null
  }
});

export const buildAuthenticatedStorageSettingsPayload = (
  settings: Awaited<ReturnType<typeof getServerStorageSettings>>
) => ({
  ...buildStorageSettingsBasePayload(settings),
  s3: {
    provider: settings?.s3?.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
    providerUrl: '',
    endpoint: '',
    region: '',
    bucket: '',
    prefix: ''
  }
});

export const buildAdminStorageSettingsPayload = (
  settings: Awaited<ReturnType<typeof getServerStorageSettings>>
) => ({
  ...buildStorageSettingsBasePayload(settings),
  s3: settings?.s3
    ? {
      provider: settings.s3.provider,
      providerUrl: settings.s3.providerUrl || '',
      endpoint: settings.s3.endpoint,
      region: settings.s3.region,
      bucket: settings.s3.bucket,
      prefix: settings.s3.prefix || '',
      hasAccessKey: Boolean(settings.s3.accessKey),
      hasSecretKey: Boolean(settings.s3.secretKey)
    }
    : {
      provider: 'generic_s3',
      providerUrl: '',
      endpoint: '',
      region: '',
      bucket: '',
      prefix: '',
      hasAccessKey: false,
      hasSecretKey: false
    }
});

export const buildMergedS3ConfigFromInput = (
  currentS3: NonNullable<Awaited<ReturnType<typeof getServerStorageSettings>>>['s3'],
  storageInput: StorageSettingsInput
) => normalizeS3Config({
  provider: storageInput.provider || currentS3?.provider || 'generic_s3',
  providerUrl: storageInput.providerUrl || currentS3?.providerUrl || null,
  endpoint: storageInput.endpoint || currentS3?.endpoint || null,
  region: storageInput.region || currentS3?.region || null,
  bucket: storageInput.bucket || currentS3?.bucket || null,
  accessKey: storageInput.accessKey || currentS3?.accessKey || null,
  secretKey: storageInput.secretKey || currentS3?.secretKey || null,
  prefix: storageInput.prefix ?? currentS3?.prefix ?? null
});

export const broadcastServerStorageSettings = async () => {
  const settings = await getServerStorageSettings();
  const authenticatedConnections = Array.from(connectionManager.getClients()).filter((connection) => Boolean(connection.userId));

  for (const connection of authenticatedConnections) {
    connection.ws.send(JSON.stringify({
      type: 'server_storage_settings',
      payload: buildAuthenticatedStorageSettingsPayload(settings)
    }));
  }
};

export const broadcastServerStorageMigrationProgress = async () => {
  const settings = await getServerStorageSettings();
  const authenticatedConnections = Array.from(connectionManager.getClients()).filter((connection) => Boolean(connection.userId));

  for (const connection of authenticatedConnections) {
    connection.ws.send(JSON.stringify({
      type: 'server_storage_migration_progress',
      payload: buildAuthenticatedStorageSettingsPayload(settings)
    }));
  }
};

export const persistMigrationProgress = async (
  serverId: string,
  target: StorageMigrationTarget,
  progress: StorageMigrationProgressState,
  message: string | null,
  status: 'running' | 'failed' | 'idle' = 'running'
) => {
  await updateServerStorageMigrationState({
    serverId,
    status,
    target: status === 'idle' ? null : target,
    total: progress.total,
    done: progress.done,
    message,
    startedAt: status === 'idle' ? null : progress.startedAt
  });
  await broadcastServerStorageMigrationProgress();
  await broadcastServerStorageSettings();
};
