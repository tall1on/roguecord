import type { Handler, HandlerMap } from '../registry';
import crypto from 'node:crypto';
import { getAccess } from '../../access';
import { consumeAdminKey, setAdminKeyEnabled } from '../../admin';
import { isMlDsaKey, refuseHost, validHistory, validPublicKey, verifyAuthSignature } from '../../authKeys';
import { withMessageEmbeds } from '../../messages/embeds';
import {
  createMessage,
  createUser,
  findPreviousIdentity,
  getLastIps,
  getMatchingActiveBan,
  getOrCreateSystemUser,
  getPendingModerationActions,
  getServer,
  getServerRoles,
  getUserById,
  getUserByPublicKey,
  getUsers,
  hasAdminUser,
  hydrateUsersWithServerRoles,
  markModerationActionEnforced,
  mustRejoin,
  rotateUserKey,
  setMustRejoin,
  setUserServerRoles,
  updateUserLastIp,
  updateUserProfile,
  updateUserRole,
  type User
} from '../../models';
import { PERMISSIONS_VERSION, userHasPermission } from '../../permissions';
import {
  buildDriverAvatarClientUrl,
  type ParsedDriverAvatarDataUrl,
  parseDriverAvatarDataUrl
} from '../../storage/driverAvatarStorage';
import { buildUserAvatarClientUrl, type ParsedUserAvatarDataUrl, parseUserAvatarDataUrl } from '../../storage/userAvatarStorage';
import { ClientConnection, connectionManager } from '../connectionManager';
import { broadcastToChannel } from '../shared/channelAccess';
import { applyInvite, checkJoin, claimJoin, isRefusal, releaseJoin, sendJoinRefusal, type JoinProof, type JoinRequest } from '../shared/joining';
import { rememberView } from './accessSync';
import { enableInbox } from '../inbox';
import {
  broadcastPresenceUpdate,
  broadcastSerializedUserUpdate,
  getResolvedUser,
  MAX_DRIVER_AVATAR_SIZE_BYTES,
  MAX_USER_AVATAR_SIZE_BYTES,
  persistDriverAvatar,
  persistUserAvatar,
  sanitizeStatusEmojiForProfile,
  sanitizeStatusTextForProfile,
  sanitizeUsernameForProfile,
  serializeMemberForViewer
} from '../shared/members';
import { getActiveServerId, getPermissionContext } from '../shared/permissionContext';
import { getPersistedS3Config } from '../shared/storageConfig';
import { normalizeIp } from './moderation';
import { isPrivilegeKey, usePrivilegeKey } from './privilegeKeys';
import { sendServerRoles } from './roles';

type AuthRequest = { username: string, publicKey: string, previousKeyIds?: string[], avatarUrl?: string | null, driverAvatarUrl?: string | null, statusEmoji?: string | null, statusText?: string | null, join?: JoinRequest };

type PendingAuth = {
  challenge: string;
  serverId: string | null;
  payload: AuthRequest;
  userId?: string;
  previous?: Awaited<ReturnType<typeof findPreviousIdentity>>;
  normalizedAvatar: ParsedUserAvatarDataUrl | null;
  normalizedDriverAvatar: ParsedDriverAvatarDataUrl | null;
  /** Lets somebody in who has no account, or was removed. */
  join?: JoinProof;
};

const pendingAuth = new WeakMap<ClientConnection, PendingAuth>();

const authError = (client: ClientConnection, message = 'Authentication failed') => client.ws.send(JSON.stringify({ type: 'error', payload: { message } }));

const handleAuthRequest = async (client: ClientConnection, payload: AuthRequest) => {
  pendingAuth.delete(client);
  const { username, publicKey, previousKeyIds = [] } = payload ?? {};
  if (typeof username !== 'string' || !username || !validPublicKey(publicKey) || !validHistory(previousKeyIds)) return authError(client);

  let normalizedAvatar: ParsedUserAvatarDataUrl | null = null;
  try {
    normalizedAvatar = payload.avatarUrl == null || payload.avatarUrl === ''
      ? null
      : parseUserAvatarDataUrl(payload.avatarUrl, MAX_USER_AVATAR_SIZE_BYTES);
  } catch (error) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: error instanceof Error ? error.message : 'Invalid profile picture.' }
    }));
    return;
  }

  if (payload.avatarUrl && !normalizedAvatar) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: 'Profile picture must be a PNG, JPG, or GIF image data URL.' }
    }));
    return;
  }

  let normalizedDriverAvatar: ParsedDriverAvatarDataUrl | null = null;
  try {
    normalizedDriverAvatar = payload.driverAvatarUrl == null || payload.driverAvatarUrl === ''
      ? null
      : parseDriverAvatarDataUrl(payload.driverAvatarUrl, MAX_DRIVER_AVATAR_SIZE_BYTES);
  } catch (error) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: error instanceof Error ? error.message : 'Invalid driver avatar.' }
    }));
    return;
  }

  if (payload.driverAvatarUrl && !normalizedDriverAvatar) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: 'Driver avatar must be a PNG or JPG image data URL.' }
    }));
    return;
  }

  const current = await getUserByPublicKey(publicKey);
  const previous = current ? undefined : await findPreviousIdentity(previousKeyIds.map(id => id.toLowerCase()));
  if (previous && !isMlDsaKey(publicKey)) return authError(client);
  const challenge = crypto.randomBytes(32).toString('hex');
  const serverId = await getActiveServerId();
  const pending: PendingAuth = { challenge, serverId, payload, userId: current?.id ?? previous?.id, previous, normalizedAvatar, normalizedDriverAvatar };
  if (await rejectBannedAuth(client, pending)) return;
  if (!pending.userId || await mustRejoin(pending.userId)) {
    const join = await checkJoin(client, payload.join);
    if (isRefusal(join)) return sendJoinRefusal(client, join, payload.join !== undefined);
    pending.join = join;
  }
  pendingAuth.set(client, pending);
  client.ws.send(JSON.stringify({ type: 'auth:challenge', payload: { challenge, serverId, previousKeyId: previous?.public_key_id } }));
};

async function rejectBannedAuth(client: ClientConnection, pending: PendingAuth) {
  const normalizedIp = normalizeIp(client.ipAddress);
  const activeBan = await getMatchingActiveBan({
    targetUserId: pending.userId,
    targetPublicKey: pending.payload.publicKey,
    targetIp: normalizedIp
  }) ?? (pending.previous && await getMatchingActiveBan({ targetPublicKey: pending.previous.public_key }));
  if (activeBan) {
    client.ws.send(JSON.stringify({
      type: 'auth:banned',
      payload: {
        reason: activeBan.reason,
        expiresAt: activeBan.expires_at,
        blacklistIdentity: activeBan.blacklist_identity === 1,
        blacklistIp: activeBan.blacklist_ip === 1,
        targetIp: normalizedIp || null
      }
    }));
    return true;
  }
  return false;
}

async function applyAuthProfile(pending: PendingAuth, user: Awaited<ReturnType<typeof getUserById>>) {
  const { payload, normalizedAvatar, normalizedDriverAvatar } = pending;
  const { username, publicKey } = payload;
  const nextStatusEmoji = payload.statusEmoji === undefined ? undefined : sanitizeStatusEmojiForProfile(payload.statusEmoji);
  const nextStatusText = payload.statusText === undefined ? undefined : sanitizeStatusTextForProfile(payload.statusText);
  if (!user) {
    const newUserId = crypto.randomUUID();
    const avatarFields = normalizedAvatar
      ? await persistUserAvatar({
          userId: newUserId,
          parsedAvatar: normalizedAvatar,
          existingUser: { avatar_url: null, avatar_storage_provider: null, avatar_storage_key: null, avatar_storage_name: null }
        })
      : {
          avatar_url: null,
          avatar_mime_type: null,
          avatar_storage_provider: null,
          avatar_storage_key: null,
          avatar_storage_name: null
        };
    const driverAvatarFields = normalizedDriverAvatar
      ? await persistDriverAvatar({
          userId: newUserId,
          parsedAvatar: normalizedDriverAvatar,
          existingUser: {
            driver_avatar_url: null,
            driver_avatar_storage_provider: null,
            driver_avatar_storage_key: null,
            driver_avatar_storage_name: null
          }
        })
      : {
          driver_avatar_url: null,
          driver_avatar_mime_type: null,
          driver_avatar_storage_provider: null,
          driver_avatar_storage_key: null,
          driver_avatar_storage_name: null
        };
    user = await createUser(
      username,
      publicKey,
      avatarFields.avatar_url,
      avatarFields.avatar_mime_type,
      avatarFields.avatar_storage_provider,
      avatarFields.avatar_storage_key,
      avatarFields.avatar_storage_name,
      nextStatusEmoji ?? null,
      nextStatusText ?? null,
      newUserId,
      driverAvatarFields
    );
  } else {
    const nextUsername = sanitizeUsernameForProfile(username);
    const shouldUpdateUsername = Boolean(nextUsername && nextUsername !== user.account_name);
    const shouldUpdateAvatar = payload.avatarUrl !== undefined;
    const shouldUpdateDriverAvatar = payload.driverAvatarUrl !== undefined;
    const shouldUpdateStatusEmoji = payload.statusEmoji !== undefined && (user.status_emoji || null) !== (nextStatusEmoji ?? null);
    const shouldUpdateStatusText = payload.statusText !== undefined && (user.status_text || null) !== (nextStatusText ?? null);

    if (shouldUpdateUsername || shouldUpdateAvatar || shouldUpdateDriverAvatar || shouldUpdateStatusEmoji || shouldUpdateStatusText) {
      const avatarFields = shouldUpdateAvatar
        ? await persistUserAvatar({
            userId: user.id,
            parsedAvatar: normalizedAvatar ?? null,
            existingUser: user
          })
        : {};
      const driverAvatarFields = shouldUpdateDriverAvatar
        ? await persistDriverAvatar({
            userId: user.id,
            parsedAvatar: normalizedDriverAvatar ?? null,
            existingUser: user
          })
        : {};
      await updateUserProfile({
        id: user.id,
        expectedPublicKey: publicKey,
        ...(shouldUpdateUsername ? { username: nextUsername! } : {}),
        ...(shouldUpdateAvatar ? avatarFields : {}),
        ...(shouldUpdateDriverAvatar ? driverAvatarFields : {}),
        ...(shouldUpdateStatusEmoji ? { status_emoji: nextStatusEmoji ?? null } : {}),
        ...(shouldUpdateStatusText ? { status_text: nextStatusText ?? null } : {})
      });
      user = (await getUserById(user.id)) || user;
    }
  }

  return user;
}

/** Creates the account, or lets a removed member back in. Returns null if the invite or password became invalid since it was checked. */
async function joinServer(client: ClientConnection, pending: PendingAuth, existing?: User) {
  const { join, payload } = pending;
  if (!join || !await claimJoin(join)) {
    const refusal = await checkJoin(client, {});
    if (isRefusal(refusal)) sendJoinRefusal(client, refusal, payload.join !== undefined);
    else authError(client, 'This invite does not work any more. Reconnect to join without it.');
    return null;
  }
  try {
    const user = await applyAuthProfile(pending, existing);
    if (existing) {
      await setMustRejoin(existing.id, false);
      // They were let in again since, so an older kick does not count any more.
      if (join.by !== 'open') for (const { id } of await getPendingModerationActions(existing.id)) await markModerationActionEnforced(id);
    }
    await applyInvite(join, user);
    return user;
  } catch (error) {
    await releaseJoin(join);
    throw error;
  }
}

const handleAuthResponse = async (client: ClientConnection, payload: { signature: string; previousSignature?: string; host?: string }) => {
  const pending = pendingAuth.get(client);
  pendingAuth.delete(client);
  if (!pending || !payload) return authError(client);
  const { challenge, serverId, previous, userId, payload: { publicKey } } = pending;
  const { host } = payload;
  const refusal = refuseHost(host);
  if (refusal) return authError(client, refusal);

  try {
    const legacy = host === undefined;
    const message = Buffer.from(previous
      ? JSON.stringify(legacy
        ? ['roguecord:rotate:v1', challenge, previous.public_key_id, publicKey]
        : ['roguecord:rotate:v2', host, serverId, challenge, previous.public_key_id, publicKey])
      : legacy ? challenge : JSON.stringify(['roguecord:auth:v2', host, serverId, challenge, publicKey]), 'utf8');
    if (!await verifyAuthSignature(publicKey, message, payload.signature)
      || (previous && !await verifyAuthSignature(previous.public_key, message, payload.previousSignature))) return authError(client);
    if (await rejectBannedAuth(client, pending)) return;
    const ip = normalizeIp(client.ipAddress) || null;
    const existing = previous ? await rotateUserKey(previous.id, previous.public_key, publicKey, ip)
      : await getUserByPublicKey(publicKey);
    if (existing?.id !== userId) return authError(client);
    const user = existing && !await mustRejoin(existing.id) ? await applyAuthProfile(pending, existing) : await joinServer(client, pending, existing);
    if (!user) return;
    if (user.public_key !== publicKey) return authError(client);
    if (await rejectBannedAuth(client, pending)) return;
    if (!await updateUserLastIp(user.id, ip, publicKey)) return authError(client);
    connectionManager.setUserId(client, user.id);
    await finishAuthentication(client, user, !existing);
  } catch (error) {
    console.error('Authentication failed:', error);
    authError(client);
  }
};

async function finishAuthentication(client: ClientConnection, user: Awaited<ReturnType<typeof createUser>>, isNewUser: boolean) {

        const pendingActions = await getPendingModerationActions(user.id);
        if (pendingActions.length > 0) {
          for (const action of pendingActions) {
            await markModerationActionEnforced(action.id);
            client.ws.send(JSON.stringify({
              type: 'moderation_action_enforced',
              payload: {
                actionType: action.action_type,
                reason: action.reason,
                deleteMode: action.delete_mode,
                deleteHours: action.delete_hours,
                blacklistIdentity: action.blacklist_identity === 1,
                blacklistIp: action.blacklist_ip === 1,
                targetIp: action.target_ip
              }
            }));
          }

          // Offline moderation is enforced immediately on next connect.
          client.ws.close(4003, 'Moderation action enforced');
          return;
        }

        const server = await getServer();
        const userWithUpdatedIp = await getResolvedUser(user.id);
        await enableInbox(client, user.id, user.public_key);
        const onlineUserIds = new Set(connectionManager.getOnlineUserIds());
        rememberView(client, await getAccess(), user.id);
        client.ws.send(JSON.stringify({
          type: 'authenticated',
          // Clients keep this name for the next sign-in, so here it is the one of the account. The member list has the nickname.
          payload: { user: { ...serializeMemberForViewer(userWithUpdatedIp || user, user.id, onlineUserIds), username: user.account_name }, server, inbox: 1, permissionsVersion: PERMISSIONS_VERSION }
        }));

        // Send full member list to the newly authenticated user
        const allUsers = await getUsers();
        const persistedS3Config = await getPersistedS3Config();
        const hydratedUsers = server?.id ? await hydrateUsersWithServerRoles(server.id, allUsers) : allUsers;
        const hydratedUsersWithResolvedAvatars = await Promise.all(
          hydratedUsers.map(async (member: any) => ({
            ...member,
            avatar_url: await buildUserAvatarClientUrl({
              userId: member.id,
              avatarUrl: member.avatar_url,
              avatarStorageProvider: member.avatar_storage_provider,
              avatarStorageKey: member.avatar_storage_key,
              avatarStorageName: member.avatar_storage_name,
              avatarMimeType: member.avatar_mime_type,
              persistedS3Config
            }),
            driver_avatar_url: await buildDriverAvatarClientUrl({
              userId: member.id,
              driverAvatarUrl: member.driver_avatar_url,
              driverAvatarStorageProvider: member.driver_avatar_storage_provider,
              driverAvatarStorageKey: member.driver_avatar_storage_key,
              driverAvatarStorageName: member.driver_avatar_storage_name,
              driverAvatarMimeType: member.driver_avatar_mime_type,
              persistedS3Config
            })
          }))
        );
        const onlineUserIdsList = connectionManager.getOnlineUserIds();
        const onlineUserIdsSet = new Set(onlineUserIdsList);
        const permissions = await getPermissionContext(user.id);
        const memberIps = permissions && userHasPermission(permissions.roles, 'view_member_ips')
          ? Object.fromEntries(await getLastIps()) : {};
        client.ws.send(JSON.stringify({
          type: 'member_list',
          payload: {
            members: hydratedUsersWithResolvedAvatars.map((member) => serializeMemberForViewer(member, user.id, onlineUserIdsSet)),
            onlineUserIds: onlineUserIdsList,
            memberIps
          }
        }));

        if (server?.id) {
          await sendServerRoles(client, server.id);
        }

        // Broadcast to others that this user is online, if they weren't already
        if (!connectionManager.isUserOnline(user.id, client)) {
          await broadcastPresenceUpdate(user.id);
        }

        // Send welcome message if new user
        if (isNewUser) {
          const server = await getServer();
          if (server && server.welcomeChannelId) {
            const systemUser = await getOrCreateSystemUser();
            const welcomeContent = `Welcome ${user.username} to the server!`;
            const message = await createMessage(server.welcomeChannelId, systemUser.id, welcomeContent);
            const messageWithUser = await withMessageEmbeds({ ...message, user: systemUser });
            
            await broadcastToChannel(server.welcomeChannelId, {
              type: 'new_message',
              payload: { message: messageWithUser }
            });
          }
        }
}

const handleSubmitAdminKey = async (client: ClientConnection, payload: { key: string }) => {
  if (!client.userId) return;
  const key = payload?.key;
  if (isPrivilegeKey(key)) return usePrivilegeKey(client, key);
  const adminExists = await hasAdminUser();

  if (adminExists) {
    setAdminKeyEnabled(false);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Bootstrap admin key is disabled' } }));
    return;
  }

  setAdminKeyEnabled(true);

  if (consumeAdminKey(key)) {
    const serverId = await getActiveServerId();
    if (serverId) {
      const roles = await getServerRoles(serverId);
      const adminRoleId = roles.find((role) => role.key === 'admin')?.id;
      if (adminRoleId) {
        await setUserServerRoles(serverId, client.userId, [adminRoleId]);
      } else {
        await updateUserRole(client.userId, 'admin');
      }
    } else {
      await updateUserRole(client.userId, 'admin');
    }
    const user = await getResolvedUser(client.userId);
    client.ws.send(JSON.stringify({
      type: 'role_updated',
      payload: { role: user?.role || 'admin', user }
    }));
    
    // Broadcast user update to all authenticated clients
    await broadcastSerializedUserUpdate(user);
  } else {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid admin key' } }));
  }
};

const exclusively = (handler: Handler): Handler => async (client, payload, type) => {
  if (client.authBusy) return authError(client);
  client.authBusy = true;
  try {
    await handler(client, payload, type);
  } finally {
    client.authBusy = false;
  }
};

/** Message types this module answers. */
export const authHandlers: HandlerMap = {
  'auth:request': exclusively(handleAuthRequest),
  'auth:response': exclusively(handleAuthResponse),
  submit_admin_key: handleSubmitAdminKey
};
