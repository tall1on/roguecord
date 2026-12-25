import { computed, ref, shallowRef, type Ref } from 'vue';
import {
  ADMIN_ROLE_KEY,
  ALL_USERS_ROLE_KEY,
  DEFAULT_MEMBER_PERMISSIONS,
  canGrantPermissions as canGrantServerPermissions,
  canGrantRole,
  getDefaultPermissionsForRoleKey,
  getHighestRolePosition as getHighestPermissionRolePosition,
  isAdminRoleKey,
  isAllUsersRoleKey,
  isRoleLowerThanHighest,
  limitRolesToTimeout,
  resolveUserPermissions,
  rolesIncludeAdmin,
  userHasServerPermission,
  type ServerPermission
} from '../../utils/serverPermissions';
import { normalizeServerRole, normalizeServerRoles } from '../../utils/wsMessageCore';
import type { MessageHandlers, Server, ServerRole, User } from './types';

type RolesContext = {
  server: Ref<Server | null>;
  currentUser: Ref<User | null>;
};

/** What the server says the signed-in member may do in each channel and category they can see. */
type OwnChannelPermissions = {
  sets: Set<string>[];
  channels: Map<string, number>;
  categories: Map<string, number>;
  uncategorized: number;
};

/** Roles, and what they allow on the server and in single channels. */
export const useRoles = ({ server, currentUser }: RolesContext) => {
  const serverRoles = ref<ServerRole[]>([]);
  /** Set while the signed-in member is in a timeout. Never for admins. */
  const ownTimeout = ref<{ until: number; reason: string | null } | null>(null);

  /** Older servers let every member do what later became permissions, and do not say so. */
  let membersHaveDefaults = true;

  const applyServerRoles = (roles: unknown) => {
    serverRoles.value = normalizeServerRoles(roles).map((role) => membersHaveDefaults && isAllUsersRoleKey(role.key)
      ? { ...role, permissions: [...DEFAULT_MEMBER_PERMISSIONS] }
      : role);
  };

  const createFallbackRole = (roleKey: string): ServerRole => ({
    id: roleKey,
    serverId: server.value?.id || '',
    key: roleKey,
    name: roleKey,
    color: null,
    permissions: getDefaultPermissionsForRoleKey(roleKey),
    isDefault: roleKey === ADMIN_ROLE_KEY || roleKey === ALL_USERS_ROLE_KEY,
    isDeletable: false,
    position: isAdminRoleKey(roleKey) ? Number.MAX_SAFE_INTEGER : 0,
    createdAt: null,
    updatedAt: null
  });

  const resolveUserServerRoles = (user: User | null | undefined): ServerRole[] => {
    if (!user) {
      return [];
    }

    // The roles that came with the member can be older than the list of the server.
    const ownRoles = Array.isArray(user.roles) ? user.roles : [];
    const ids = new Set([...(Array.isArray(user.role_ids) ? user.role_ids : []), ...ownRoles.map((role) => role.id)]);
    let resolved = serverRoles.value.filter((role) => ids.has(role.id));
    if (!resolved.length) resolved = ownRoles;
    if (!resolved.length) {
      const roleKey = user.role || 'user';
      resolved = [getServerRoleByKey(roleKey) || createFallbackRole(roleKey)];
    }

    const everyone = getServerRoleByKey(ALL_USERS_ROLE_KEY);
    if (everyone && !resolved.some((role) => role.id === everyone.id)) resolved = [...resolved, everyone];
    return ownTimeout.value && user.id === currentUser.value?.id ? limitRolesToTimeout(resolved) : resolved;
  };

  const getPrimaryServerRole = (user: User | null | undefined) => {
    const resolvedRoles = resolveUserServerRoles(user);
    return [...resolvedRoles]
      .filter((role) => !isAllUsersRoleKey(role.key))
      .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name))[0]
      || resolvedRoles[0]
      || null;
  };

  const getUserRoleKeys = (user: User | null | undefined): string[] => {
    const primaryRole = user?.role || 'user';
    const keys = resolveUserServerRoles(user).map((role) => role.key).filter(Boolean);
    return Array.from(new Set([primaryRole, ...keys]));
  };

  const userHasRole = (user: User | null | undefined, roleKeys: string[]) => {
    const keys = new Set(getUserRoleKeys(user));
    return roleKeys.some((roleKey) => keys.has(roleKey));
  };

  const userIsAdmin = (user: User | null | undefined) => rolesIncludeAdmin(resolveUserServerRoles(user));

  const getUserServerPermissions = (user: User | null | undefined): ServerPermission[] => {
    return resolveUserPermissions(resolveUserServerRoles(user));
  };

  const userHasPermission = (user: User | null | undefined, permission: ServerPermission) => {
    return userHasServerPermission(resolveUserServerRoles(user), permission);
  };

  const currentUserHasPermission = (permission: ServerPermission) => userHasPermission(currentUser.value, permission);
  const currentUserIsAdmin = computed(() => userIsAdmin(currentUser.value));
  const currentUserPermissions = computed(() => getUserServerPermissions(currentUser.value));

  const getUserHighestRolePosition = (user: User | null | undefined) => {
    return getHighestPermissionRolePosition(resolveUserServerRoles(user));
  };

  const canManageServerRole = (role: ServerRole | null | undefined, actor: User | null | undefined = currentUser.value) => {
    if (!role) {
      return false;
    }

    const actorRoles = resolveUserServerRoles(actor);
    return userHasServerPermission(actorRoles, 'manage_roles') && isRoleLowerThanHighest(actorRoles, role);
  };

  const canManageTargetUser = (
    targetUser: User | null | undefined,
    permission: ServerPermission = 'manage_roles',
    actor: User | null | undefined = currentUser.value
  ) => {
    if (!targetUser || !actor || targetUser.id === actor.id) {
      return false;
    }

    const actorRoles = resolveUserServerRoles(actor);
    if (!userHasServerPermission(actorRoles, permission)) {
      return false;
    }

    return getHighestPermissionRolePosition(resolveUserServerRoles(targetUser)) < getHighestPermissionRolePosition(actorRoles);
  };

  const getAssignableRoles = (actor: User | null | undefined = currentUser.value) => {
    const actorRoles = resolveUserServerRoles(actor);
    return serverRoles.value.filter((role) => !isAllUsersRoleKey(role.key) && canGrantRole(actorRoles, role));
  };

  const canGrantRolePermissions = (
    permissions: readonly string[] | string | null | undefined,
    actor: User | null | undefined = currentUser.value
  ) => {
    return canGrantServerPermissions(resolveUserServerRoles(actor), permissions);
  };

  const getServerRoleByKey = (roleKey: string | null | undefined) => {
    const normalizedRoleKey = typeof roleKey === 'string' ? roleKey.trim() : '';
    if (!normalizedRoleKey) {
      return null;
    }

    return serverRoles.value.find((role) => role.key === normalizedRoleKey) || null;
  };

  const getServerRoleColor = (roleKey: string | null | undefined) => {
    return getServerRoleByKey(roleKey)?.color || null;
  };

  const channelPermissions = shallowRef<OwnChannelPermissions | null>(null);

  const applyChannelPermissions = (payload: any) => {
    channelPermissions.value = Array.isArray(payload?.sets) ? {
      sets: payload.sets.map((set: unknown) => new Set(Array.isArray(set) ? set as string[] : [])),
      channels: new Map(Object.entries(payload.channels ?? {}) as [string, number][]),
      categories: new Map(Object.entries(payload.categories ?? {}) as [string, number][]),
      uncategorized: Number(payload.uncategorized)
    } : null;
  };

  /** Servers without channel permissions only know what the roles allow. */
  const canInChannel = (channelId: string | null | undefined, permission: ServerPermission) => {
    const own = channelPermissions.value;
    if (!own) return currentUserHasPermission(permission);
    const index = own.channels.get(channelId ?? '');
    return index !== undefined && own.sets[index]?.has(permission) === true;
  };

  /** For what is created in a category, or outside of all categories. */
  const canInCategory = (categoryId: string | null, permission: ServerPermission) => {
    const own = channelPermissions.value;
    if (!own) return currentUserHasPermission(permission);
    const index = categoryId ? own.categories.get(categoryId) : own.uncategorized;
    return index !== undefined && own.sets[index]?.has(permission) === true;
  };

  /** The list is requested right after this, so nothing has to be corrected here. */
  const setPermissionsVersion = (version: unknown) => {
    membersHaveDefaults = !(Number(version) >= 2);
  };

  const handlers: MessageHandlers = {
    moderation_state: (payload: any) => {
      ownTimeout.value = payload.own_timeout ?? null;
    },
    server_roles_list: (payload: any) => {
      applyServerRoles(payload.roles);
    },
    server_roles_updated: (payload, normalized) => handlers.server_roles_list!(payload, normalized),
    server_roles_reordered: (payload, normalized) => handlers.server_roles_list!(payload, normalized),
    server_role_created: (payload: any) => {
      const normalizedRole = normalizeServerRole(payload.role);
      if (normalizedRole) {
        const nextRoles = serverRoles.value.some((role) => role.id === normalizedRole.id)
          ? serverRoles.value.map((role) => role.id === normalizedRole.id ? normalizedRole : role)
          : [...serverRoles.value, normalizedRole];
        applyServerRoles(nextRoles);
      }
    },
    server_role_updated: (payload, normalized) => handlers.server_role_created!(payload, normalized),
    server_role_deleted: (payload: any) => {
      const roleId = typeof payload.roleId === 'string' ? payload.roleId : '';
      if (roleId) {
        serverRoles.value = serverRoles.value.filter((role) => role.id !== roleId);
      }
    }
  };

  const resetRoles = () => {
    serverRoles.value = [];
    channelPermissions.value = null;
    ownTimeout.value = null;
    membersHaveDefaults = true;
  };

  return {
    serverRoles,
    ownTimeout,
    getPrimaryServerRole,
    resolveUserServerRoles,
    getUserRoleKeys,
    userHasRole,
    userIsAdmin,
    getUserServerPermissions,
    userHasPermission,
    currentUserHasPermission,
    currentUserIsAdmin,
    currentUserPermissions,
    getUserHighestRolePosition,
    canManageServerRole,
    canManageTargetUser,
    getAssignableRoles,
    canGrantRolePermissions,
    getServerRoleByKey,
    getServerRoleColor,
    canInChannel,
    canInCategory,
    applyChannelPermissions,
    setPermissionsVersion,
    resetRoles,
    handlers
  };
};
