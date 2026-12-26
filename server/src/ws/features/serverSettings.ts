import type { HandlerMap } from '../registry';
import { serverLookChanged } from '../../signals';
import {
  getServer,
  getServerStorageSettings,
  updateServerSettings,
  updateServerStorageLastError,
  updateServerStorageMigrationState,
  updateServerStorageSettings
} from '../../models';
import { type ServerPermission, userHasPermission } from '../../permissions';
import { type S3StorageConfig, validateS3Configuration } from '../../storage/s3Storage';
import { isStorageMoving, StorageBusyError, withStorageMove } from '../../storage/storageGate';
import { runStorageMigration } from '../../storage/storageMigration';
import { ClientConnection, connectionManager } from '../connectionManager';
import { getPermissionContext, requireServerPermission } from '../shared/permissionContext';
import { auditServerSettings } from '../shared/settingsAudit';
import {
  cleanupServerIconReference,
  cleanupStaleS3ServerIcons,
  migrateServerIconToS3IfNeeded,
  normalizePersistedServerIconPath,
  storeServerIcon
} from '../shared/serverIcons';
import {
  broadcastServerStorageMigrationProgress,
  broadcastServerStorageSettings,
  buildAdminStorageSettingsPayload,
  buildAuthenticatedStorageSettingsPayload,
  buildMergedS3ConfigFromInput,
  getPersistedS3Config,
  normalizeS3Config,
  persistMigrationProgress,
  type StorageSettingsInput,
  type StorageSettingsProvider
} from '../shared/storageConfig';

const handleUpdateServerSettings = async (client: ClientConnection, payload: { serverId: string, title: string, rulesChannelId: string | null, welcomeChannelId: string | null }) => {
  if (!client.userId) return;
  
  const settingsPermissionContext = await getPermissionContext(client.userId);
  const canManage = (permission: ServerPermission) => !!settingsPermissionContext && userHasPermission(settingsPermissionContext.roles, permission);
  if (!settingsPermissionContext || !(canManage('manage_server_settings') || (payload && 'storage' in payload && canManage('manage_storage_settings')))) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Insufficient permissions to update server settings' } }));
    return;
  }

  let typedPayload = payload as {
    serverId: string;
    title: string;
    rulesChannelId: string | null;
    welcomeChannelId: string | null;
    iconDataUrl?: string | null;
    removeIcon?: boolean;
    storage?: {
      enabled?: boolean;
      provider?: StorageSettingsProvider;
      providerUrl?: string;
      endpoint?: string;
      region?: string;
      bucket?: string;
      accessKey?: string;
      secretKey?: string;
      prefix?: string;
      storageType?: 'data_dir' | 's3';
      s3?: {
        provider?: StorageSettingsProvider;
        providerUrl?: string;
        endpoint?: string;
        region?: string;
        bucket?: string;
        accessKey?: string;
        secretKey?: string;
        prefix?: string;
      };
    };
  };

  if (!canManage('manage_server_settings')) {
    // Storage managers may not change anything else.
    const current = await getServer();
    typedPayload = {
      serverId: typedPayload.serverId,
      storage: typedPayload.storage,
      title: current?.title || current?.name || '',
      rulesChannelId: current?.rulesChannelId ?? null,
      welcomeChannelId: current?.welcomeChannelId ?? null
    };
  }
  const { serverId, title, rulesChannelId, welcomeChannelId } = typedPayload;
  
  if (!serverId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server ID is required' } }));
    return;
  }

  if (settingsPermissionContext.serverId !== serverId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server does not match the active server' } }));
    return;
  }

  if (typedPayload.storage && !canManage('manage_storage_settings')) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Insufficient permissions to update storage settings' } }));
    return;
  }

  if (typedPayload.storage && isStorageMoving()) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: new StorageBusyError().message } }));
    return;
  }

  const normalizedTitle = (title || '').trim();
  if (!normalizedTitle) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server title is required' } }));
    return;
  }

  try {
    const currentServer = await getServer();
    const previousStorage = typedPayload.storage ? await getServerStorageSettings() : undefined;
    const previousIconPath = currentServer?.id === serverId ? currentServer.iconPath || null : null;
    let currentStorageType: 'data_dir' | 's3' | null = null;
    let normalizedCurrentS3Config: S3StorageConfig | null = null;

    if (typedPayload.storage) {
      const currentStorage = await getServerStorageSettings();
      currentStorageType = currentStorage?.storageType ?? null;
      const currentS3 = currentStorage?.s3 ?? null;
      const rawStorageInput = typedPayload.storage;
      const nestedS3Input = rawStorageInput?.s3;
      const storageInput: StorageSettingsInput = {
        enabled: typeof rawStorageInput?.enabled === 'boolean'
          ? rawStorageInput.enabled
          : rawStorageInput?.storageType === 's3',
        provider: rawStorageInput?.provider ?? nestedS3Input?.provider,
        providerUrl: rawStorageInput?.providerUrl ?? nestedS3Input?.providerUrl,
        endpoint: rawStorageInput?.endpoint ?? nestedS3Input?.endpoint,
        region: rawStorageInput?.region ?? nestedS3Input?.region,
        bucket: rawStorageInput?.bucket ?? nestedS3Input?.bucket,
        accessKey: rawStorageInput?.accessKey ?? nestedS3Input?.accessKey,
        secretKey: rawStorageInput?.secretKey ?? nestedS3Input?.secretKey,
        prefix: rawStorageInput?.prefix ?? nestedS3Input?.prefix
      };

        if (storageInput.enabled) {
          const mergedS3Config = buildMergedS3ConfigFromInput(currentS3, storageInput);
          normalizedCurrentS3Config = mergedS3Config;

          const validation = await validateS3Configuration(mergedS3Config);
        if (!validation.ok) {
          await updateServerStorageLastError({
            serverId,
            storageLastError: validation.message
          });
          client.ws.send(JSON.stringify({
            type: 'error',
            payload: { message: validation.message }
          }));
          return;
        }

        await updateServerStorageMigrationState({
          serverId,
          status: 'running',
          target: 's3',
          total: 0,
          done: 0,
          message: null,
          startedAt: new Date().toISOString()
        });
        await broadcastServerStorageMigrationProgress();
        await broadcastServerStorageSettings();

        try {
          const progress = await withStorageMove(async () => {
            const result = await runStorageMigration({
              target: 's3',
              sourceS3Config: currentStorageType === 's3' ? normalizeS3Config(currentS3 || {}) : null,
              targetS3Config: mergedS3Config,
              onProgress: (state) => persistMigrationProgress(serverId, 's3', state, null)
            });
            await updateServerStorageSettings({
              serverId,
              storageType: 's3',
              storageProvider: mergedS3Config.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
              storageProviderUrl: mergedS3Config.providerUrl || null,
              s3Endpoint: mergedS3Config.endpoint,
              s3Region: mergedS3Config.region,
              s3Bucket: mergedS3Config.bucket,
              s3AccessKey: mergedS3Config.accessKey,
              s3SecretKey: mergedS3Config.secretKey,
              s3Prefix: mergedS3Config.prefix || null,
              storageLastError: null
            });
            return result;
          });
          await updateServerStorageMigrationState({
            serverId,
            status: 'idle',
            target: null,
            total: progress.total,
            done: progress.done,
            message: null,
            startedAt: null
          });
          await broadcastServerStorageMigrationProgress();
          await broadcastServerStorageSettings();
        } catch (migrationError) {
          const message = migrationError instanceof Error ? migrationError.message : 'Storage migration to S3 failed';
          await updateServerStorageLastError({ serverId, storageLastError: message });
          await updateServerStorageMigrationState({
            serverId,
            status: 'failed',
            target: 's3',
            total: 0,
            done: 0,
            message,
            startedAt: new Date().toISOString()
          });
          await broadcastServerStorageMigrationProgress();
          await broadcastServerStorageSettings();
          throw migrationError;
        }
      } else {
        if (currentStorage?.storageType === 's3') {
          if (!currentS3) {
            client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Current S3 configuration is missing' } }));
            return;
          }

          const currentS3Config = normalizeS3Config(currentS3);
          normalizedCurrentS3Config = currentS3Config;
          await updateServerStorageMigrationState({
            serverId,
            status: 'running',
            target: 'data_dir',
            total: 0,
            done: 0,
            message: null,
            startedAt: new Date().toISOString()
          });
          await broadcastServerStorageMigrationProgress();
          await broadcastServerStorageSettings();

          try {
            const progress = await withStorageMove(async () => {
              const result = await runStorageMigration({
                target: 'data_dir',
                sourceS3Config: currentS3Config,
                targetS3Config: null,
                onProgress: (state) => persistMigrationProgress(serverId, 'data_dir', state, null)
              });
              await updateServerStorageSettings({
                serverId,
                storageType: 'data_dir',
                storageProvider: currentS3?.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
                storageProviderUrl: currentS3?.providerUrl || null,
                s3Endpoint: currentS3?.endpoint || null,
                s3Region: currentS3?.region || null,
                s3Bucket: currentS3?.bucket || null,
                s3AccessKey: currentS3?.accessKey || null,
                s3SecretKey: currentS3?.secretKey || null,
                s3Prefix: currentS3?.prefix || null,
                storageLastError: null
              });
              return result;
            });
            await updateServerStorageMigrationState({
              serverId,
              status: 'idle',
              target: null,
              total: progress.total,
              done: progress.done,
              message: null,
              startedAt: null
            });

            const normalizedExistingIconPath = normalizePersistedServerIconPath(serverId, previousIconPath);
            if (currentServer && normalizedExistingIconPath !== previousIconPath) {
              await updateServerSettings(
                serverId,
                currentServer.title || currentServer.name,
                currentServer.rulesChannelId || null,
                currentServer.welcomeChannelId || null,
                normalizedExistingIconPath
              );
            }

            await broadcastServerStorageMigrationProgress();
            await broadcastServerStorageSettings();
          } catch (migrationError) {
            const message = migrationError instanceof Error ? migrationError.message : 'Storage migration to data directory failed';
            await updateServerStorageLastError({ serverId, storageLastError: message });
            await updateServerStorageMigrationState({
              serverId,
              status: 'failed',
              target: 'data_dir',
              total: 0,
              done: 0,
              message,
              startedAt: new Date().toISOString()
            });
            await broadcastServerStorageMigrationProgress();
            await broadcastServerStorageSettings();
            throw migrationError;
          }
        } else {
          await updateServerStorageSettings({
            serverId,
            storageType: 'data_dir',
            storageProvider: currentS3?.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
            storageProviderUrl: currentS3?.providerUrl || null,
            s3Endpoint: currentS3?.endpoint || null,
            s3Region: currentS3?.region || null,
            s3Bucket: currentS3?.bucket || null,
            s3AccessKey: currentS3?.accessKey || null,
            s3SecretKey: currentS3?.secretKey || null,
            s3Prefix: currentS3?.prefix || null,
            storageLastError: null
          });
        }
      }
    }

    let nextIconPath: string | null | undefined = undefined;
    if (typedPayload.removeIcon === true) {
      nextIconPath = null;
    } else if (typeof typedPayload.iconDataUrl === 'string' && typedPayload.iconDataUrl.trim()) {
      nextIconPath = await storeServerIcon(serverId, typedPayload.iconDataUrl);
    } else if (typedPayload.storage?.enabled === true && currentStorageType !== 's3' && normalizedCurrentS3Config) {
      nextIconPath = await migrateServerIconToS3IfNeeded({
        serverId,
        currentIconPath: previousIconPath,
        s3Config: normalizedCurrentS3Config
      });
    } else if (previousIconPath) {
      nextIconPath = normalizePersistedServerIconPath(serverId, previousIconPath);
    }

    await updateServerSettings(serverId, normalizedTitle, rulesChannelId, welcomeChannelId, nextIconPath);

    if (typeof nextIconPath !== 'undefined' && previousIconPath && previousIconPath !== nextIconPath) {
      await cleanupServerIconReference(serverId, previousIconPath);
    }

    if (typeof nextIconPath !== 'undefined') {
      const persistedS3Config = await getPersistedS3Config();
      if (persistedS3Config) {
        const activeKey = nextIconPath && nextIconPath.startsWith('s3:')
          ? nextIconPath.slice('s3:'.length).trim()
          : null;
        try {
          await cleanupStaleS3ServerIcons({
            serverId,
            s3Config: persistedS3Config,
            activeKey: activeKey || null
          });
        } catch (error) {
          console.warn('Failed cleaning up stale S3 server icon objects', { serverId, error });
        }
      }
    }

    const updatedServer = await getServer();
    const updatedStorageSettings = await getServerStorageSettings();
    await auditServerSettings(settingsPermissionContext.user.id, { before: currentServer, after: updatedServer },
      typedPayload.storage ? { before: previousStorage, after: updatedStorageSettings } : null);
    
    connectionManager.broadcastToAuthenticated({
      type: 'server_settings_updated',
      payload: { server: updatedServer }
    });

    serverLookChanged.emit();
    connectionManager.broadcastToAuthenticated({
      type: 'SERVER_UPDATED',
      payload: { server: updatedServer }
    });

    client.ws.send(JSON.stringify({
      type: 'server_storage_settings',
      payload: userHasPermission(settingsPermissionContext.roles, 'manage_storage_settings')
        ? buildAdminStorageSettingsPayload(updatedStorageSettings)
        : buildAuthenticatedStorageSettingsPayload(updatedStorageSettings)
    }));
  } catch (error) {
    console.error('Failed to update server settings:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to update server settings' } }));
  }
};

const handleTestServerStorageS3 = async (
  client: ClientConnection,
  payload: {
    storage?: {
      enabled?: boolean;
      provider?: StorageSettingsProvider;
      providerUrl?: string;
      endpoint?: string;
      region?: string;
      bucket?: string;
      accessKey?: string;
      secretKey?: string;
      prefix?: string;
      storageType?: 'data_dir' | 's3';
      s3?: {
        provider?: StorageSettingsProvider;
        providerUrl?: string;
        endpoint?: string;
        region?: string;
        bucket?: string;
        accessKey?: string;
        secretKey?: string;
        prefix?: string;
      };
    };
  }
) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_storage_settings', 'Insufficient permissions to test storage settings'))) {
    return;
  }

  const currentStorage = await getServerStorageSettings();
  const currentS3 = currentStorage?.s3 ?? null;
  const rawStorageInput = payload?.storage || {};
  const nestedS3Input = rawStorageInput?.s3;
  const storageInput: StorageSettingsInput = {
    enabled: typeof rawStorageInput?.enabled === 'boolean'
      ? rawStorageInput.enabled
      : rawStorageInput?.storageType === 's3',
    provider: rawStorageInput?.provider ?? nestedS3Input?.provider,
    providerUrl: rawStorageInput?.providerUrl ?? nestedS3Input?.providerUrl,
    endpoint: rawStorageInput?.endpoint ?? nestedS3Input?.endpoint,
    region: rawStorageInput?.region ?? nestedS3Input?.region,
    bucket: rawStorageInput?.bucket ?? nestedS3Input?.bucket,
    accessKey: rawStorageInput?.accessKey ?? nestedS3Input?.accessKey,
    secretKey: rawStorageInput?.secretKey ?? nestedS3Input?.secretKey,
    prefix: rawStorageInput?.prefix ?? nestedS3Input?.prefix
  };

  try {
    const mergedS3Config = buildMergedS3ConfigFromInput(currentS3, storageInput);

    const validation = await validateS3Configuration(mergedS3Config);
    client.ws.send(JSON.stringify({
      type: 'server_storage_test_result',
      payload: validation.ok
        ? { ok: true, message: 'S3 connection test succeeded.' }
        : { ok: false, message: validation.message }
    }));
  } catch (error) {
    client.ws.send(JSON.stringify({
      type: 'server_storage_test_result',
      payload: {
        ok: false,
        message: error instanceof Error ? error.message : 'Invalid S3 configuration'
      }
    }));
  }
};

const handleGetServerStorageSettings = async (client: ClientConnection) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_storage_settings', 'Insufficient permissions to read storage settings'))) {
    return;
  }

  try {
    const settings = await getServerStorageSettings();
    client.ws.send(JSON.stringify({
      type: 'server_storage_settings',
      payload: buildAdminStorageSettingsPayload(settings)
    }));
  } catch (error) {
    console.error('Failed to read storage settings:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to read storage settings' } }));
  }
};

const handleGetServer = async (client: ClientConnection) => {
  if (!client.userId) return;

  try {
    const server = await getServer();
    client.ws.send(JSON.stringify({
      type: 'server_state',
      payload: { server }
    }));
  } catch (error) {
    console.error('Failed to read server state:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to read server state' } }));
  }
};

/** Message types this module answers. */
export const serverSettingsHandlers: HandlerMap = {
  update_server_settings: handleUpdateServerSettings,
  UPDATE_SERVER_SETTINGS: handleUpdateServerSettings,
  get_server_storage_settings: handleGetServerStorageSettings,
  test_server_storage_s3: handleTestServerStorageS3,
  get_server: handleGetServer
};
