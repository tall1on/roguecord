import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { registerMessageOrigins } from '../../messages/messageOrigins';
import {
  createWebhook, deleteWebhook, getUserById, getWebhook, getWebhooks, renameWebhook, setWebhookAvatar, setWebhookToken, type Webhook, type WebhookAvatar
} from '../../models';
import { cleanName } from '../../names';
import { pictureType, webhookAvatarUrl } from '../../pictures';
import { createToken, hashToken } from '../../secrets';
import type { ClientConnection } from '../connectionManager';
import { requireChannelPermission } from '../shared/channelAccess';
import { isId } from '../shared/messageTargets';
import { reply, replyError } from '../shared/reply';

registerMessageOrigins();

const MAX_WEBHOOKS = 15;
const MAX_NAME = 80;
/** Clients make it small before they send it. */
const MAX_AVATAR_BYTES = 512 * 1024;

const describeWebhook = async ({ token_hash: _, avatar_version, owner_id, ...webhook }: Webhook) => ({
  ...webhook,
  avatar_url: avatar_version && webhookAvatarUrl(webhook.id, avatar_version),
  owner_name: (await getUserById(owner_id))?.username ?? null
});

const readName = (value: unknown): string | null => {
  const name = typeof value === 'string' ? cleanName(value) : '';
  return name && name.length <= MAX_NAME ? name : null;
};

/** Undefined if the payload says nothing about it, null to remove it, false if it is no picture. */
function readAvatar(value: unknown): WebhookAvatar | null | undefined | false {
  if (value === undefined || value === null) return value;
  const encoded = typeof value === 'string' && value.length <= MAX_AVATAR_BYTES * 1.4 ? /^data:image\/[a-z+]+;base64,([A-Za-z0-9+/]+=*)$/.exec(value)?.[1] : undefined;
  const data = Buffer.from(encoded ?? '', 'base64');
  const mimeType = pictureType(data);
  return mimeType && data.length <= MAX_AVATAR_BYTES ? { data, mimeType } : false;
}

const mayManage = (client: ClientConnection, channelId: string, notFound?: string) =>
  requireChannelPermission(client, channelId, 'manage_webhooks', notFound ?? 'You cannot manage webhooks in this channel', notFound);

/** A webhook somebody may manage. For others it does not exist. */
async function requireWebhook(client: ClientConnection, payload: { webhook_id?: unknown } | undefined): Promise<Webhook | null> {
  if (!client.userId) return null;
  const webhook = isId(payload?.webhook_id) ? await getWebhook(payload.webhook_id) : undefined;
  if (!webhook) replyError(client, 'Webhook not found');
  else if (await mayManage(client, webhook.channel_id, 'Webhook not found')) return webhook;
  return null;
}

const audit = async (client: ClientConnection, action: string, webhook: Webhook, details: Record<string, unknown> = {}) => recordAudit({
  actorId: client.userId!, action: `webhook.${action}`, targetType: 'webhook', targetId: webhook.id, targetName: webhook.name,
  details: { channel_id: webhook.channel_id, channel_name: (await getAccess()).channel(webhook.channel_id)?.name, ...details }
});

const handleGetWebhooks = async (client: ClientConnection, payload: { channel_id?: unknown }) => {
  if (!client.userId || !isId(payload?.channel_id) || !await mayManage(client, payload.channel_id)) return;
  reply(client, 'webhooks_list', {
    channel_id: payload.channel_id, limit: MAX_WEBHOOKS, webhooks: await Promise.all((await getWebhooks(payload.channel_id)).map(describeWebhook))
  });
};

const handleCreateWebhook = async (client: ClientConnection, payload: { channel_id?: unknown; name?: unknown; avatar?: unknown }) => {
  if (!client.userId || !isId(payload?.channel_id) || !await mayManage(client, payload.channel_id)) return;
  if ((await getAccess()).channel(payload.channel_id)?.type !== 'text') return replyError(client, 'Webhooks are only for text channels');
  const name = readName(payload.name);
  const avatar = readAvatar(payload.avatar);
  if (!name) return replyError(client, `The name must have 1 to ${MAX_NAME} characters`);
  if (avatar === false) return replyError(client, 'The picture must be a PNG, JPG, GIF or WebP with at most 512 KB');
  const token = createToken();
  const webhook = await createWebhook({ channel_id: payload.channel_id, name, token_hash: hashToken(token), owner_id: client.userId }, MAX_WEBHOOKS);
  if (!webhook) return replyError(client, `A channel can have at most ${MAX_WEBHOOKS} webhooks`);
  if (avatar) await setWebhookAvatar(webhook.id, avatar);
  await audit(client, 'create', webhook);
  reply(client, 'webhook_created', { webhook: await describeWebhook((await getWebhook(webhook.id)) ?? webhook), token });
};

const handleUpdateWebhook = async (client: ClientConnection, payload: { webhook_id?: unknown; name?: unknown; avatar?: unknown }) => {
  const webhook = await requireWebhook(client, payload);
  if (!webhook) return;
  const name = payload.name === undefined ? webhook.name : readName(payload.name);
  const avatar = readAvatar(payload.avatar);
  if (!name) return replyError(client, `The name must have 1 to ${MAX_NAME} characters`);
  if (avatar === false) return replyError(client, 'The picture must be a PNG, JPG, GIF or WebP with at most 512 KB');
  if (name !== webhook.name) await renameWebhook(webhook.id, name);
  if (avatar !== undefined) await setWebhookAvatar(webhook.id, avatar);
  const updated = await getWebhook(webhook.id);
  if (!updated) return replyError(client, 'Webhook not found');
  if (name !== webhook.name || avatar !== undefined) {
    await audit(client, 'update', webhook, {
      ...(name === webhook.name ? {} : { name: { from: webhook.name, to: name } }), ...(avatar === undefined ? {} : { picture: avatar ? 'changed' : 'removed' })
    });
  }
  reply(client, 'webhook_updated', { webhook: await describeWebhook(updated) });
};

const handleResetToken = async (client: ClientConnection, payload: { webhook_id?: unknown }) => {
  const webhook = await requireWebhook(client, payload);
  if (!webhook) return;
  const token = createToken();
  await setWebhookToken(webhook.id, hashToken(token), client.userId!);
  await audit(client, 'token', webhook);
  reply(client, 'webhook_token', { webhook_id: webhook.id, token });
};

const handleDeleteWebhook = async (client: ClientConnection, payload: { webhook_id?: unknown }) => {
  const webhook = await requireWebhook(client, payload);
  if (!webhook) return;
  if (await deleteWebhook(webhook.id)) await audit(client, 'delete', webhook);
  reply(client, 'webhook_deleted', { webhook_id: webhook.id });
};

/** Message types this module answers. */
export const webhookHandlers: HandlerMap = {
  get_webhooks: handleGetWebhooks,
  create_webhook: handleCreateWebhook,
  update_webhook: handleUpdateWebhook,
  reset_webhook_token: handleResetToken,
  delete_webhook: handleDeleteWebhook
};
