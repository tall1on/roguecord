import { WebSocket } from 'ws';
import { getAccess, type AccessSnapshot } from '../../access';
import { countOpenComplaints } from '../../models';
import { connectionManager, type ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { canHandleComplaints } from '../shared/moderation';

/** What each client was told last. */
const told = new WeakMap<ClientConnection, string>();

/** The own timeout, and for moderators who else is in one and how many complaints wait for them. */
async function describeModeration(access: AccessSnapshot, userId: string) {
  const own = access.timeoutOf(userId);
  return {
    own_timeout: own && { until: own.until, reason: own.reason },
    ...(access.mustAcceptRules(userId) ? { must_accept_rules: true } : {}),
    timeouts: access.serverPermissions(userId).has('timeout_members')
      ? [...access.timeouts.values()].filter((timeout) => access.timeoutOf(timeout.user_id))
      : null,
    open_complaints: canHandleComplaints(access, userId) ? await countOpenComplaints(userId) : null
  };
}

/** Tells a client what changed for it. Runs after every change of roles and timeouts, for everybody who asked once. */
export async function syncModeration(client: ClientConnection, access: AccessSnapshot, first = false) {
  const { userId } = client;
  if (!userId || !(first || told.has(client))) return;
  const state = JSON.stringify(await describeModeration(access, userId));
  if (client.userId !== userId || client.ws.readyState !== WebSocket.OPEN || (!first && told.get(client) === state)) return;
  told.set(client, state);
  client.ws.send(`{"type":"moderation_state","payload":${state}}`);
}

/** After a complaint came in or was dealt with. */
export async function syncAllModeration() {
  const access = await getAccess();
  for (const client of [...connectionManager.getClients()]) await syncModeration(client, access);
}

/** Message types this module answers. */
export const moderationSyncHandlers: HandlerMap = {
  get_moderation_state: async (client) => syncModeration(client, await getAccess(), true)
};
