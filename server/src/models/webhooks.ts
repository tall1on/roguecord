import crypto from 'node:crypto';
import { db } from '../db';
import { dbAll, dbGet, dbRun } from './store';

export interface Webhook {
  id: string;
  channel_id: string;
  name: string;
  /** Changes with the picture. Null without one. */
  avatar_version: string | null;
  token_hash: string;
  /** Who knows the token. It can mention everyone as long as they could. */
  owner_id: string;
  created_at: number;
  last_used_at: number | null;
}

export type WebhookAvatar = { data: Buffer; mimeType: string };

const columns = 'id, channel_id, name, avatar_version, token_hash, owner_id, created_at, last_used_at';

export const getWebhook = (id: string) => dbGet<Webhook>(`SELECT ${columns} FROM webhooks WHERE id = ?`, [id]);
export const getWebhooks = (channelId: string) => dbAll<Webhook>(`SELECT ${columns} FROM webhooks WHERE channel_id = ? ORDER BY created_at, rowid`, [channelId]);

/** Returns undefined if the channel has as many as it may have, or is gone. */
export const createWebhook = async (webhook: Pick<Webhook, 'channel_id' | 'name' | 'token_hash' | 'owner_id'>, limit: number): Promise<Webhook | undefined> => {
  const id = crypto.randomUUID();
  await dbRun(`INSERT INTO webhooks (id, channel_id, name, token_hash, owner_id, created_at)
    SELECT ?, id, ?, ?, ?, ? FROM channels WHERE id = ? AND (SELECT COUNT(*) FROM webhooks WHERE channel_id = channels.id) < ?`,
  [id, webhook.name, webhook.token_hash, webhook.owner_id, Date.now(), webhook.channel_id, limit]);
  return getWebhook(id);
};

export const renameWebhook = (id: string, name: string) => dbRun('UPDATE webhooks SET name = ? WHERE id = ?', [name, id]);

export const setWebhookToken = (id: string, tokenHash: string, ownerId: string) =>
  dbRun('UPDATE webhooks SET token_hash = ?, owner_id = ? WHERE id = ?', [tokenHash, ownerId, id]);

export const setWebhookAvatar = (id: string, avatar: WebhookAvatar | null) => dbRun(
  'UPDATE webhooks SET avatar = ?, avatar_mime_type = ?, avatar_version = ? WHERE id = ?',
  [avatar?.data.toString('base64') ?? null, avatar?.mimeType ?? null, avatar ? crypto.createHash('sha256').update(avatar.data).digest('hex').slice(0, 16) : null, id]);

export const getWebhookAvatar = async (id: string): Promise<WebhookAvatar | null> => {
  const row = await dbGet<{ avatar: string | null; avatar_mime_type: string | null }>('SELECT avatar, avatar_mime_type FROM webhooks WHERE id = ?', [id]);
  return row?.avatar && row.avatar_mime_type ? { data: Buffer.from(row.avatar, 'base64'), mimeType: row.avatar_mime_type } : null;
};

export const markWebhookUsed = (id: string) => dbRun('UPDATE webhooks SET last_used_at = ? WHERE id = ?', [Date.now(), id]);

export const deleteWebhook = async (id: string): Promise<boolean> => await db.run('DELETE FROM webhooks WHERE id = ?', [id]) > 0;
