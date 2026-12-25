import { WebSocket } from 'ws';
import type { AccessSnapshot } from '../../access';
import { getUserById, getUserServerRoles, type User } from '../../models';
import { getHighestRolePosition, type ServerPermission } from '../../permissions';
import { connectionManager, type ClientConnection } from '../connectionManager';
import type { getPermissionContext } from './permissionContext';

type Context = NonNullable<Awaited<ReturnType<typeof getPermissionContext>>>;

export const sendTo = (client: ClientConnection, type: string, payload: object) => client.ws.send(JSON.stringify({ type, payload }));
export const sendError = (client: ClientConnection, message: string) => sendTo(client, 'error', { message });

/** The text a moderator gave as reason, or null. */
export const readReason = (value: unknown): string | null => {
  const reason = typeof value === 'string' ? value.trim().slice(0, 512).trim() : '';
  return reason || null;
};

/** A length of time in seconds, or null if it is not one within these limits. */
export const readDuration = (value: unknown, min: number, max: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;

/** An id from an answer of this server, so that a list can go on after it. */
export const readCursor = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

/** Echoed in answers, because a client can ask again before the first answer arrives. */
export const requestIdOf = (payload: any): string | null =>
  typeof payload?.request_id === 'string' && payload.request_id.length <= 64 ? payload.request_id : null;

/** The accounts of the server itself. */
export const isBuiltInUser = (user: Pick<User, 'public_key' | 'role'>): boolean =>
  user.role === 'system' || user.role === 'bot' || user.public_key === '__system__' || user.public_key === '__rss_bot__';

/**
 * Finds somebody that a moderator wants to act on, and answers the client if they may not: only members below the own
 * highest role, never oneself, and never the accounts of the server. `done` completes "System and bot users cannot be …".
 */
export async function requireLowerMember(client: ClientConnection, context: Context, targetUserId: unknown, done: string): Promise<User | null> {
  if (typeof targetUserId !== 'string' || !targetUserId || targetUserId === context.user.id) {
    sendError(client, 'Invalid target user');
    return null;
  }
  const target = await getUserById(targetUserId);
  if (!target) sendError(client, 'Target user not found');
  else if (isBuiltInUser(target)) sendError(client, `System and bot users cannot be ${done}`);
  else if (getHighestRolePosition(await getUserServerRoles(context.serverId, target.id, target.role)) >= getHighestRolePosition(context.roles)) {
    sendError(client, 'You can only moderate members below your highest role');
  } else return target;
  return null;
}

const COMPLAINT_PERMISSIONS: ServerPermission[] = ['kick_members', 'ban_members', 'timeout_members'];

/** Whoever can do something about a complaint may read it. */
export const canHandleComplaints = (access: AccessSnapshot, userId: string): boolean =>
  COMPLAINT_PERMISSIONS.some((permission) => access.serverPermissions(userId).has(permission));

export function sendToMembersWith(access: AccessSnapshot, permission: ServerPermission, message: object) {
  const data = JSON.stringify(message);
  for (const { ws, userId } of connectionManager.getClients()) {
    if (userId && ws.readyState === WebSocket.OPEN && access.serverPermissions(userId).has(permission)) ws.send(data);
  }
}
