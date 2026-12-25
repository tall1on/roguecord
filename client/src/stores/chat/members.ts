import { ref, type Ref } from 'vue';
import { normalizePresenceStatus } from '../../utils/wsMessageCore';
import type { MessageHandlers, PresenceStatus, User } from './types';

type MembersContext = {
  currentUser: Ref<User | null>;
  currentUserRole: Ref<string>;
  send: (type: string, payload?: any) => boolean;
  normalizeUser: (user: any) => User;
  normalizeUsers: (members: any[]) => User[];
  saveLocalStatusEmoji: (statusEmoji: string | null) => void;
  saveLocalStatusText: (statusText: string | null) => void;
  onMemberList: () => void;
};

/** Everybody on the server, and who is online. */
export const useMembers = ({
  currentUser, currentUserRole, send, normalizeUser, normalizeUsers, saveLocalStatusEmoji, saveLocalStatusText, onMemberList
}: MembersContext) => {
  const users = ref<User[]>([]);
  const onlineUserIds = ref<Set<string>>(new Set());
  const pendingPresenceStatus = ref<PresenceStatus>('online');
  const memberIps = ref<Record<string, string>>({});

  const isUserEffectivelyOnline = (user: User | null | undefined) => {
    if (!user?.id || !onlineUserIds.value.has(user.id)) {
      return false;
    }

    return normalizePresenceStatus(user.status) !== 'invisible';
  };

  const getUserPresenceStatus = (user: User | null | undefined): PresenceStatus => {
    if (!user?.id) {
      return 'invisible';
    }

    if (!onlineUserIds.value.has(user.id)) {
      return 'invisible';
    }

    return normalizePresenceStatus(user.status);
  };

  const setPresenceStatus = (status: PresenceStatus) => {
    const normalizedStatus = normalizePresenceStatus(status);
    pendingPresenceStatus.value = normalizedStatus;

    if (currentUser.value) {
      currentUser.value = {
        ...currentUser.value,
        status: normalizedStatus
      };

      const existingIndex = users.value.findIndex((user) => user.id === currentUser.value?.id);
      if (existingIndex >= 0) {
        const nextUsers = [...users.value];
        nextUsers[existingIndex] = {
          ...nextUsers[existingIndex],
          status: normalizedStatus
        };
        users.value = nextUsers;
      }
    }

    send('set_presence', { status: normalizedStatus });
  };

  const handlers: MessageHandlers = {
    member_list: (payload: any, normalized: boolean) => {
      users.value = Array.isArray(payload.members)
        ? (normalized ? payload.members as User[] : normalizeUsers(payload.members))
        : [];
      onlineUserIds.value = new Set(payload.onlineUserIds);
      memberIps.value = payload.memberIps || {};
      onMemberList();
      if (currentUser.value) {
        const refreshedCurrentUser = users.value.find((user) => user.id === currentUser.value?.id) || currentUser.value;
        currentUser.value = {
          ...refreshedCurrentUser,
          status: normalizePresenceStatus(refreshedCurrentUser.status)
        };
        pendingPresenceStatus.value = normalizePresenceStatus(currentUser.value.status);
      }
    },
    member_roles_updated: (payload: any, normalized: boolean) => {
      const updatedUser = normalized ? payload.user as User : normalizeUser(payload.user);
      const existingIndex = users.value.findIndex((user) => user.id === updatedUser.id);
      if (existingIndex >= 0) {
        const nextUsers = [...users.value];
        nextUsers.splice(existingIndex, 1, updatedUser);
        users.value = nextUsers;
      }

      if (currentUser.value?.id === updatedUser.id) {
        currentUser.value = updatedUser;
        pendingPresenceStatus.value = normalizePresenceStatus(updatedUser.status);
        currentUserRole.value = updatedUser.role;
      }
    },
    presence_updated: (payload: any, normalized: boolean) => {
      const updatedUser = normalized ? payload.user as User : normalizeUser(payload.user);
      const effectiveStatus = payload.user?.effective_presence_status;
      if (effectiveStatus === 'online' || effectiveStatus === 'idle' || effectiveStatus === 'dnd') {
        onlineUserIds.value.add(updatedUser.id);
      } else if (effectiveStatus === 'offline' || effectiveStatus === 'invisible') {
        onlineUserIds.value.delete(updatedUser.id);
      }
      const existingIndex = users.value.findIndex((user) => user.id === updatedUser.id);
      if (existingIndex >= 0) {
        const nextUsers = [...users.value];
        nextUsers.splice(existingIndex, 1, {
          ...nextUsers[existingIndex],
          ...updatedUser
        });
        users.value = nextUsers;
      } else {
        users.value = [...users.value, updatedUser];
      }

      if (currentUser.value?.id === updatedUser.id) {
        currentUser.value = {
          ...currentUser.value,
          ...updatedUser
        };
        pendingPresenceStatus.value = normalizePresenceStatus(updatedUser.status);
        currentUserRole.value = currentUser.value.role;
      }
    },
    user_presence_updated: (payload, normalized) => handlers.presence_updated!(payload, normalized),
    status_profile_updated: (payload: any, normalized: boolean) => {
      const updatedUser = normalized ? payload.user as User : normalizeUser(payload.user);
      const existingIndex = users.value.findIndex((user) => user.id === updatedUser.id);
      if (existingIndex >= 0) {
        const nextUsers = [...users.value];
        nextUsers.splice(existingIndex, 1, {
          ...nextUsers[existingIndex],
          ...updatedUser
        });
        users.value = nextUsers;
      } else {
        users.value = [...users.value, updatedUser];
      }

      if (currentUser.value?.id === updatedUser.id) {
        currentUser.value = {
          ...currentUser.value,
          ...updatedUser
        };
        saveLocalStatusEmoji(updatedUser.status_emoji || null);
        saveLocalStatusText(updatedUser.status_text || null);
        currentUserRole.value = currentUser.value.role;
      }
    },
    member_removed: (payload: any) => {
      const removedUserId = (payload.userId || payload.targetUserId) as string | undefined;
      if (!removedUserId) return;
      users.value = users.value.filter((u) => u.id !== removedUserId);
      onlineUserIds.value.delete(removedUserId);
      if (memberIps.value[removedUserId]) {
        const nextIps = { ...memberIps.value };
        delete nextIps[removedUserId];
        memberIps.value = nextIps;
      }
    },
    user_online: (payload: any, normalized: boolean) => {
      onlineUserIds.value.add(payload.user.id);
      if (!users.value.find(u => u.id === payload.user.id)) {
        users.value.push(normalized ? payload.user as User : normalizeUser(payload.user));
      } else {
        const nextUser = normalized ? payload.user as User : normalizeUser(payload.user);
        users.value = users.value.map((user) => user.id === nextUser.id ? { ...user, ...nextUser } : user);
      }
      if (currentUser.value?.id === payload.user.id) {
        const nextUser = normalized ? payload.user as User : normalizeUser(payload.user);
        currentUser.value = nextUser;
        pendingPresenceStatus.value = normalizePresenceStatus(nextUser.status);
      }
    },
    user_offline: (payload: any) => {
      onlineUserIds.value.delete(payload.userId);
      if (currentUser.value?.id === payload.userId) {
        currentUser.value!.status = 'invisible';
      }
    },
    user_updated: (payload: any, normalized: boolean) => {
      const updatedUser = normalized ? payload.user as User : normalizeUser(payload.user);
      // A new array, because the names in calls follow it.
      users.value = users.value.some((user) => user.id === updatedUser.id)
        ? users.value.map((user) => user.id === updatedUser.id ? updatedUser : user)
        : [...users.value, updatedUser];
      if (currentUser.value?.id === updatedUser.id) {
        currentUser.value = updatedUser;
        pendingPresenceStatus.value = normalizePresenceStatus(currentUser.value.status);
        currentUserRole.value = currentUser.value.role;
      }
    },
    role_updated: (payload: any, normalized: boolean) => {
      currentUserRole.value = typeof payload.role === 'string' ? payload.role : currentUser.value?.role || 'user';
      if (payload.user) {
        currentUser.value = normalized ? payload.user as User : normalizeUser(payload.user);
      }
    }
  };

  return {
    users,
    onlineUserIds,
    pendingPresenceStatus,
    memberIps,
    isUserEffectivelyOnline,
    getUserPresenceStatus,
    setPresenceStatus,
    handlers
  };
};
