import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { hasMessages, hasThreads } from '../../channelRules';
import { GUEST_ID } from '../../mcp/guest';
import { getServer, isOpenToAssistants, setOpenToAssistants } from '../../models';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { requireServerPermission } from '../shared/permissionContext';
import { reply, replyError } from '../shared/reply';

const PROBLEM = 'You cannot change the settings for AI assistants';

/** With the channels it is about, so that nobody opens more than they think. */
async function sendSettings(client: ClientConnection) {
  const access = await getAccess();
  const channels = access.visibleChannels(GUEST_ID).filter(({ id, type }) => (hasMessages(type) || hasThreads(type)) && access.can(GUEST_ID, id, 'read_message_history'));
  reply(client, 'assistant_settings', { open: await isOpenToAssistants(), channels: channels.map(({ id, name, type }) => ({ id, name, type })) });
}

const handleGet = async (client: ClientConnection) => {
  if (await requireServerPermission(client, 'manage_server_settings', PROBLEM)) await sendSettings(client);
};

const handleUpdate = async (client: ClientConnection, payload: { open?: unknown } | undefined) => {
  const context = await requireServerPermission(client, 'manage_server_settings', PROBLEM);
  if (!context) return;
  const open = payload?.open;
  if (typeof open !== 'boolean') return replyError(client, 'Invalid settings');
  const before = await isOpenToAssistants();
  if (open !== before) {
    await setOpenToAssistants(open);
    await recordAudit({
      actorId: context.user.id, action: 'server.assistants', targetType: 'server', targetId: context.serverId, targetName: (await getServer())?.title,
      details: { open: { from: before, to: open } }
    });
  }
  await sendSettings(client);
};

/** Message types this module answers. */
export const assistantHandlers: HandlerMap = {
  get_assistant_settings: handleGet,
  update_assistant_settings: handleUpdate
};
