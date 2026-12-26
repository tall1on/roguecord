import { getAccess } from '../../access';
import { getServer, getUserById, getUserServerRoles } from '../../models';
import { limitRolesToTimeout, type ServerPermission, userHasPermission } from '../../permissions';
import { ClientConnection } from '../connectionManager';

export const getActiveServerId = async () => {
  const server = await getServer();
  return server?.id || null;
};

type ServerPermissionContext = {
  serverId: string;
  user: NonNullable<Awaited<ReturnType<typeof getUserById>>>;
  roles: Awaited<ReturnType<typeof getUserServerRoles>>;
};

export const getPermissionContext = async (userId: string, requestedServerId?: string | null): Promise<ServerPermissionContext | null> => {
  const activeServerId = await getActiveServerId();
  const normalizedRequestedServerId = (requestedServerId || '').trim();
  const serverId = normalizedRequestedServerId || activeServerId;
  if (!serverId) return null;
  if (normalizedRequestedServerId && activeServerId && normalizedRequestedServerId !== activeServerId) return null;

  const user = await getUserById(userId);
  if (!user) return null;

  const roles = await getUserServerRoles(serverId, user.id, user.role);
  return { serverId, user, roles: (await getAccess()).isLimited(userId) ? limitRolesToTimeout(roles) : roles };
};

export const hasResolvedPermission = async (userId: string, permission: ServerPermission, serverId?: string | null) => {
  const context = await getPermissionContext(userId, serverId);
  return context ? userHasPermission(context.roles, permission) : false;
};

export const requireServerPermission = async (
  client: ClientConnection,
  permission: ServerPermission,
  errorMessage: string,
  serverId?: string | null
): Promise<ServerPermissionContext | null> => {
  if (!client.userId) return null;
  const context = await getPermissionContext(client.userId, serverId);
  if (!context || !userHasPermission(context.roles, permission)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: errorMessage } }));
    return null;
  }
  return context;
};
