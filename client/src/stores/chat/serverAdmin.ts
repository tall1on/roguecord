import { ref, type Ref } from 'vue';
import { normalizeServerPermissions, type ServerPermission } from '../../utils/serverPermissions';
import type { SocketWait } from './socketWait';
import type {
  Category, Channel, MessageHandlers, ModerationDeleteMode, Server, ServerRole, ServerRoleFormInput,
  ServerStorageSettings, ServerStorageTestResult, User
} from './types';

type ServerAdminContext = Pick<SocketWait, 'request'> & {
  server: Ref<Server | null>;
  serverRoles: Ref<ServerRole[]>;
  users: Ref<User[]>;
  onlineUserIds: Ref<Set<string>>;
  lastError: Ref<string | null>;
  send: (type: string, payload?: any) => boolean;
  applyServerState: (server: Server) => void;
};

const defaultStorageSettings = (): ServerStorageSettings => ({
  storageType: 'data_dir',
  storageLastError: null,
  s3: {
    provider: 'generic_s3',
    providerUrl: '',
    endpoint: '',
    region: '',
    bucket: '',
    prefix: '',
    hasAccessKey: false,
    hasSecretKey: false
  },
  migration: {
    status: 'idle',
    target: null,
    total: 0,
    done: 0,
    message: null,
    startedAt: null,
    updatedAt: null
  }
});

/** Changing the server itself: channels, roles, settings and members. */
export const useServerAdmin = ({ server, serverRoles, users, onlineUserIds, lastError, send, applyServerState, request }: ServerAdminContext) => {
  const serverStorageSettings = ref<ServerStorageSettings>(defaultStorageSettings());

  const normalizeServerStorageSettings = (payload: any): ServerStorageSettings => ({
    storageType: payload.storageType === 's3' ? 's3' : 'data_dir',
    storageLastError: typeof payload.storageLastError === 'string' ? payload.storageLastError : null,
    s3: {
      provider: payload?.s3?.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
      providerUrl: payload?.s3?.providerUrl || '',
      endpoint: payload?.s3?.endpoint || '',
      region: payload?.s3?.region || '',
      bucket: payload?.s3?.bucket || '',
      prefix: payload?.s3?.prefix || '',
      hasAccessKey: payload?.s3?.hasAccessKey === true,
      hasSecretKey: payload?.s3?.hasSecretKey === true
    },
    migration: {
      status: payload?.migration?.status === 'running' || payload?.migration?.status === 'failed'
        ? payload.migration.status
        : 'idle',
      target: payload?.migration?.target === 's3' || payload?.migration?.target === 'data_dir'
        ? payload.migration.target
        : null,
      total: Number.isFinite(Number(payload?.migration?.total)) ? Math.max(0, Number(payload.migration.total)) : 0,
      done: Number.isFinite(Number(payload?.migration?.done)) ? Math.max(0, Number(payload.migration.done)) : 0,
      message: typeof payload?.migration?.message === 'string' && payload.migration.message.trim()
        ? payload.migration.message
        : null,
      startedAt: typeof payload?.migration?.startedAt === 'string' && payload.migration.startedAt.trim()
        ? payload.migration.startedAt
        : null,
      updatedAt: typeof payload?.migration?.updatedAt === 'string' && payload.migration.updatedAt.trim()
        ? payload.migration.updatedAt
        : null
    }
  });

  let pendingStorageTestResolve: ((result: ServerStorageTestResult) => void) | null = null;
  let pendingStorageTestTimeout: number | null = null;

  const reorderCategories = (updatedCategories: Array<Pick<Category, 'id' | 'position'>>) => {
    if (!updatedCategories.length) {
      return;
    }

    send('reorder_categories', {
      categories: updatedCategories.map((category) => ({
        id: category.id,
        position: category.position
      }))
    });
  };

  const deleteCategory = (category_id: string) => {
    if (!category_id) {
      lastError.value = 'Category ID is required';
      return;
    }

    send('delete_category', { category_id });
  };

  const deleteUncategorizedCategory = () => {
    send('delete_uncategorized_category');
  };

  const deleteChannel = (channel_id: string) => {
    if (!channel_id) {
      lastError.value = 'Channel ID is required';
      return;
    }
    send('delete_channel', { channel_id });
  };

  const reorderChannels = (updatedChannels: Array<Pick<Channel, 'id' | 'category_id' | 'position'>>) => {
    if (!updatedChannels.length) {
      return;
    }

    send('reorder_channels', {
      channels: updatedChannels.map((channel) => ({
        id: channel.id,
        category_id: channel.category_id,
        position: channel.position
      }))
    });
  };

  const updateServerSettings = (
    serverId: string,
    title: string,
    rulesChannelId: string | null,
    welcomeChannelId: string | null,
    storage?: {
      storageType: 'data_dir' | 's3';
      s3?: {
        provider: 'generic_s3' | 'cloudflare_r2';
        providerUrl: string;
        endpoint: string;
        region: string;
        bucket: string;
        accessKey: string;
        secretKey: string;
        prefix: string;
      };
    },
    icon?: {
      iconDataUrl?: string | null;
      removeIcon?: boolean;
    }
  ) => {
    if (server.value && server.value.id === serverId) {
      applyServerState({
        ...server.value,
        title: (title || '').trim() || server.value.title,
        rulesChannelId,
        welcomeChannelId
      });
    }

    send('update_server_settings', {
      serverId,
      title,
      rulesChannelId,
      welcomeChannelId,
      iconDataUrl: icon?.iconDataUrl,
      removeIcon: icon?.removeIcon === true,
      storage: storage
        ? {
          enabled: storage.storageType === 's3',
          provider: storage.s3?.provider,
          providerUrl: storage.s3?.providerUrl,
          endpoint: storage.s3?.endpoint,
          region: storage.s3?.region,
          bucket: storage.s3?.bucket,
          accessKey: storage.s3?.accessKey,
          secretKey: storage.s3?.secretKey,
          prefix: storage.s3?.prefix
        }
        : undefined
    });
  };

  const testServerStorageSettings = async (storage: {
    storageType: 'data_dir' | 's3';
    s3?: {
      provider: 'generic_s3' | 'cloudflare_r2';
      providerUrl: string;
      endpoint: string;
      region: string;
      bucket: string;
      accessKey: string;
      secretKey: string;
      prefix: string;
    };
  }): Promise<ServerStorageTestResult> => {
    if (pendingStorageTestTimeout) {
      window.clearTimeout(pendingStorageTestTimeout);
      pendingStorageTestTimeout = null;
    }

    return new Promise<ServerStorageTestResult>((resolve) => {
      pendingStorageTestResolve = resolve;
      pendingStorageTestTimeout = window.setTimeout(() => {
        if (pendingStorageTestResolve) {
          pendingStorageTestResolve({
            ok: false,
            message: 'Storage connection test timed out. Please try again.'
          });
          pendingStorageTestResolve = null;
        }
        pendingStorageTestTimeout = null;
      }, 15000);

      send('test_server_storage_s3', {
        storage: {
          enabled: storage.storageType === 's3',
          provider: storage.s3?.provider,
          providerUrl: storage.s3?.providerUrl,
          endpoint: storage.s3?.endpoint,
          region: storage.s3?.region,
          bucket: storage.s3?.bucket,
          accessKey: storage.s3?.accessKey,
          secretKey: storage.s3?.secretKey,
          prefix: storage.s3?.prefix
        }
      });
    });
  };

  const requestServerStorageSettings = () => {
    send('get_server_storage_settings');
  };

  const requestServerRoles = () => {
    const activeServerId = server.value?.id?.trim();
    if (!activeServerId) {
      return;
    }

    send('get_server_roles', {
      serverId: activeServerId
    });
  };

  const createServerRole = (
    serverId: string,
    name: string,
    color: string | null,
    permissions: ServerPermission[] = [],
    position?: number | null
  ) => {
    send('create_server_role', {
      serverId,
      name,
      color,
      permissions,
      ...(typeof position === 'number' ? { position } : {})
    });
  };

  const updateServerRole = (
    serverId: string,
    roleId: string,
    name: string,
    color: string | null,
    permissions?: ServerPermission[]
  ) => {
    send('update_server_role', {
      serverId,
      roleId,
      name,
      color,
      ...(Array.isArray(permissions) ? { permissions } : {})
    });
  };

  const deleteServerRole = (serverId: string, roleId: string) => {
    send('delete_server_role', {
      serverId,
      roleId
    });
  };

  const reorderServerRoles = (serverId: string, roles: Array<{ id: string; position: number }>) => {
    send('reorder_server_roles', {
      serverId,
      roles
    });
  };

  /** Resolves when the server has applied the roles. It replaces all of them, so changes must not overlap. */
  const assignMemberRoles = async (serverId: string, userId: string, roleIds: string[]) => {
    await request('assign_member_roles', { serverId, userId, roleIds }, (message) =>
      message?.type === 'member_roles_updated' && message.payload?.user?.id === userId ? true : null);
  };

  const updateServerRoles = async (roles: ServerRoleFormInput[]) => {
    const normalizedRoles = roles.map((role) => {
      const existingRole = serverRoles.value.find((entry) => entry.id === role.id);
      return {
        id: role.id,
        name: role.name.trim(),
        color: (() => {
          const normalizedColor = (role.color || '').trim().toLowerCase();
          return /^#([0-9a-f]{6})$/.test(normalizedColor) ? normalizedColor : null;
        })(),
        permissions: normalizeServerPermissions(existingRole?.key, role.permissions || [], { fallbackToLegacy: false })
      };
    });

    const existingRoles = normalizedRoles.map((role) => serverRoles.value.find((existingRole) => existingRole.id === role.id));
    const invalidRole = normalizedRoles.find((role) => !role.name);
    if (invalidRole) {
      throw new Error('Role name is required');
    }

    if (existingRoles.some((role) => !role)) {
      throw new Error('Role metadata is out of date. Reopen server settings and try again.');
    }

    const changedRoles = normalizedRoles.filter((role, index) => {
      const existingRole = existingRoles[index];
      if (!existingRole) {
        return false;
      }

      const currentPermissions = existingRole.permissions.join('\u0000');
      const nextPermissions = role.permissions.join('\u0000');
      return role.name !== existingRole.name || role.color !== existingRole.color || nextPermissions !== currentPermissions;
    });

    const activeServerId = server.value?.id?.trim();
    if (!activeServerId) {
      throw new Error('Server metadata is unavailable. Reopen server settings and try again.');
    }

    for (const role of changedRoles) {
      updateServerRole(activeServerId, role.id, role.name, role.color, role.permissions);
    }

    return changedRoles.length;
  };

  const submitAdminKey = (key: string) => {
    send('submit_admin_key', { key });
  };

  const kickMember = (targetUserId: string, options: { reason?: string; deleteMode?: ModerationDeleteMode; deleteHours?: number }) => {
    const reason = (options.reason || '').trim();
    const deleteMode = options.deleteMode || 'none';
    const payload: {
      targetUserId: string;
      reason?: string;
      deleteMode?: ModerationDeleteMode;
      deleteHours?: number;
    } = {
      targetUserId,
      deleteMode
    };

    if (reason) {
      payload.reason = reason;
    }
    if (deleteMode === 'hours' && typeof options.deleteHours === 'number' && options.deleteHours > 0) {
      payload.deleteHours = options.deleteHours;
    }

    users.value = users.value.filter((u) => u.id !== targetUserId);
    onlineUserIds.value.delete(targetUserId);
    send('kick_member', payload);
  };

  const banMember = (
    targetUserId: string,
    options: {
      reason?: string;
      deleteMode?: ModerationDeleteMode;
      deleteHours?: number;
      blacklistIdentity?: boolean;
      blacklistIp?: boolean;
    }
  ) => {
    const reason = (options.reason || '').trim();
    const deleteMode = options.deleteMode || 'none';
    const payload: {
      targetUserId: string;
      reason?: string;
      deleteMode?: ModerationDeleteMode;
      deleteHours?: number;
      blacklistIdentity?: boolean;
      blacklistIp?: boolean;
    } = {
      targetUserId,
      deleteMode
    };

    if (reason) {
      payload.reason = reason;
    }
    if (deleteMode === 'hours' && typeof options.deleteHours === 'number' && options.deleteHours > 0) {
      payload.deleteHours = options.deleteHours;
    }
    if (options.blacklistIdentity) {
      payload.blacklistIdentity = true;
    }
    if (options.blacklistIp) {
      payload.blacklistIp = true;
    }

    users.value = users.value.filter((u) => u.id !== targetUserId);
    onlineUserIds.value.delete(targetUserId);
    send('ban_member', payload);
  };

  const handlers: MessageHandlers = {
    server_storage_settings: (payload: any) => {
      serverStorageSettings.value = normalizeServerStorageSettings(payload);
    },
    server_storage_migration_progress: (payload: any) => {
      serverStorageSettings.value = normalizeServerStorageSettings(payload);
    },
    server_storage_test_result: (payload: any) => {
      const result: ServerStorageTestResult = {
        ok: payload?.ok === true,
        message: typeof payload?.message === 'string' && payload.message.trim()
          ? payload.message
          : (payload?.ok === true ? 'S3 connection test succeeded.' : 'S3 connection test failed.')
      };

      if (pendingStorageTestTimeout) {
        window.clearTimeout(pendingStorageTestTimeout);
        pendingStorageTestTimeout = null;
      }

      if (pendingStorageTestResolve) {
        pendingStorageTestResolve(result);
        pendingStorageTestResolve = null;
      }
    }
  };

  const resetServerAdmin = () => {
    serverStorageSettings.value = defaultStorageSettings();
  };

  return {
    serverStorageSettings,
    reorderCategories,
    deleteCategory,
    deleteUncategorizedCategory,
    deleteChannel,
    reorderChannels,
    updateServerSettings,
    testServerStorageSettings,
    requestServerStorageSettings,
    requestServerRoles,
    createServerRole,
    updateServerRole,
    deleteServerRole,
    reorderServerRoles,
    assignMemberRoles,
    updateServerRoles,
    submitAdminKey,
    kickMember,
    banMember,
    resetServerAdmin,
    handlers
  };
};
