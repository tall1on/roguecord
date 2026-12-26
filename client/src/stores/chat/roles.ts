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

/** What somebody may do in each channel and category they can see, as the server says. */
type ChannelGrants = {
  sets: Set<string>[];
  channels: Map<string, number>;
  categories: Map<string, number>;
  uncategorized: number;
};

const readGrants = (payload: any): ChannelGrants | null => Array.isArray(payload?.sets) ? {
  sets: payload.sets.map((set: unknown) => new Set(Array.isArray(set) ? set as string[] : [])),
  channels: new Map(Object.entries(payload.channels ?? {}) as [string, number][]),
  categories: new Map(Object.entries(payload.categories ?? {}) as [string, number][]),
  uncategorized: Number(payload.uncategorized)
} : null;

const grantsChannel = (grants: ChannelGrants, channelId: string, permission: ServerPermission) => {
  const index = grants.channels.get(channelId);
  return index !== undefined && grants.sets[index]?.has(permission) === true;
};

const grantsCategory = (grants: ChannelGrants, categoryId: string | null, permission: ServerPermission) => {
  const index = categoryId ? grants.categories.get(categoryId) : grants.uncategorized;
  return index !== undefined && grants.sets[index]?.has(permission) === true;
};

/** What somebody may do, to continue with it elsewhere. */
export type RolesState = {
  serverRoles: ServerRole[];
  channelPermissions: ChannelGrants | null;
  ownTimeout: { until: number; reason: string | null } | null;
  mustAcceptRules: boolean;
  membersHaveDefaults: boolean;
};

/** Roles, and what they allow on the server and in single channels. */
export const useRoles = ({ server, currentUser }: RolesContext) => {
  const serverRoles = ref<ServerRole[]>([]);
  /** Set while the signed-in member is in a timeout. Never for admins. */
  const ownTimeout = ref<{ until: number; reason: string | null } | null>(null);
  /** Until the signed-in member accepted the rules, they have the same rights as in a timeout. */
  const mustAcceptRules = ref(false);
  /** Whether the signed-in member can only read, whatever rights they have. */
  const isLimited = computed(() => !!ownTimeout.value || mustAcceptRules.value);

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
    return isLimited.value && user.id === currentUser.value?.id ? limitRolesToTimeout(resolved) : resolved;
  };

  /** The roles the signed-in member looks at the server with, instead of their own. */
  const rolePreview = shallowRef<{ roleIds: string[]; grants: ChannelGrants } | null>(null);

  /**
   * The roles that decide what the app offers. While viewing as other roles it is what those allow, but never more than
   * the own ones do. The server always checks the real roles.
   */
  const getActingRoles = (user: User | null | undefined): ServerRole[] => {
    const own = resolveUserServerRoles(user);
    const preview = rolePreview.value;
    if (!preview || !user || user.id !== currentUser.value?.id) return own;
    const granted = new Set(resolveUserPermissions(own));
    return serverRoles.value
      .filter((role) => isAllUsersRoleKey(role.key) || preview.roleIds.includes(role.id))
      // Some keys stand for permissions of their own.
      .map((role) => ({
        ...role, key: isAllUsersRoleKey(role.key) ? role.key : role.id, permissions: role.permissions.filter((permission) => granted.has(permission))
      }));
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

  const userIsAdmin = (user: User | null | undefined) => rolesIncludeAdmin(getActingRoles(user));

  const getUserServerPermissions = (user: User | null | undefined): ServerPermission[] => {
    return resolveUserPermissions(getActingRoles(user));
  };

  const userHasPermission = (user: User | null | undefined, permission: ServerPermission) => {
    return userHasServerPermission(getActingRoles(user), permission);
  };

  const currentUserHasPermission = (permission: ServerPermission) => userHasPermission(currentUser.value, permission);
  const currentUserIsAdmin = computed(() => userIsAdmin(currentUser.value));
  const currentUserPermissions = computed(() => getUserServerPermissions(currentUser.value));

  const getUserHighestRolePosition = (user: User | null | undefined) => {
    return getHighestPermissionRolePosition(getActingRoles(user));
  };

  const canManageServerRole = (role: ServerRole | null | undefined, actor: User | null | undefined = currentUser.value) => {
    if (!role) {
      return false;
    }

    const actorRoles = getActingRoles(actor);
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

    const actorRoles = getActingRoles(actor);
    if (!userHasServerPermission(actorRoles, permission)) {
      return false;
    }

    return getHighestPermissionRolePosition(resolveUserServerRoles(targetUser)) < getHighestPermissionRolePosition(actorRoles);
  };

  const getAssignableRoles = (actor: User | null | undefined = currentUser.value) => {
    const actorRoles = getActingRoles(actor);
    return serverRoles.value.filter((role) => !isAllUsersRoleKey(role.key) && canGrantRole(actorRoles, role));
  };

  const canGrantRolePermissions = (
    permissions: readonly string[] | string | null | undefined,
    actor: User | null | undefined = currentUser.value
  ) => {
    return canGrantServerPermissions(getActingRoles(actor), permissions);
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

  const channelPermissions = shallowRef<ChannelGrants | null>(null);
  /** Whether the server knows permissions per channel, and so everything that came with them. */
  const hasChannelPermissions = computed(() => channelPermissions.value !== null);

  const applyChannelPermissions = (payload: any) => {
    channelPermissions.value = readGrants(payload);
  };

  /** Servers without channel permissions only know what the roles allow. */
  const canInChannel = (channelId: string | null | undefined, permission: ServerPermission) => {
    const own = channelPermissions.value;
    if (!own) return currentUserHasPermission(permission);
    const preview = rolePreview.value;
    return grantsChannel(own, channelId ?? '', permission) && (!preview || grantsChannel(preview.grants, channelId ?? '', permission));
  };

  /** For what is created in a category, or outside of all categories. */
  const canInCategory = (categoryId: string | null, permission: ServerPermission) => {
    const own = channelPermissions.value;
    if (!own) return currentUserHasPermission(permission);
    const preview = rolePreview.value;
    return grantsCategory(own, categoryId, permission) && (!preview || grantsCategory(preview.grants, categoryId, permission));
  };

  const applyRolePreview = (payload: any) => {
    const roleIds = Array.isArray(payload?.role_ids) ? payload.role_ids as string[] : [];
    const grants = readGrants(payload?.permissions);
    rolePreview.value = roleIds.length && grants ? { roleIds, grants } : null;
  };

  /** Whether the lists show it. Only viewing as other roles hides something the server sent. */
  const isChannelShown = (channelId: string) => !rolePreview.value || rolePreview.value.grants.channels.has(channelId);
  const isCategoryShown = (categoryId: string) => !rolePreview.value || rolePreview.value.grants.categories.has(categoryId);

  /** What the chosen roles may do in a channel, also where the member may not do it. */
  const canPreviewInChannel = (channelId: string, permission: ServerPermission) =>
    !!rolePreview.value && grantsChannel(rolePreview.value.grants, channelId, permission);

  /** The list is requested right after this, so nothing has to be corrected here. */
  const setPermissionsVersion = (version: unknown) => {
    membersHaveDefaults = !(Number(version) >= 2);
  };

  const handlers: MessageHandlers = {
    moderation_state: (payload: any) => {
      ownTimeout.value = payload.own_timeout ?? null;
      mustAcceptRules.value = payload.must_accept_rules === true;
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
    mustAcceptRules.value = false;
    rolePreview.value = null;
    membersHaveDefaults = true;
  };

  const exportState = (): RolesState => ({
    serverRoles: serverRoles.value, channelPermissions: channelPermissions.value, ownTimeout: ownTimeout.value,
    mustAcceptRules: mustAcceptRules.value, membersHaveDefaults
  });
  const importState = (state: RolesState) => {
    membersHaveDefaults = state.membersHaveDefaults;
    serverRoles.value = state.serverRoles;
    channelPermissions.value = state.channelPermissions;
    ownTimeout.value = state.ownTimeout;
    mustAcceptRules.value = state.mustAcceptRules;
  };

  return {
    exportState,
    importState,
    serverRoles,
    ownTimeout,
    mustAcceptRules,
    isLimited,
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
    hasChannelPermissions,
    rolePreview,
    applyRolePreview,
    isChannelShown,
    isCategoryShown,
    canPreviewInChannel,
    applyChannelPermissions,
    setPermissionsVersion,
    resetRoles,
    handlers
  };
};
