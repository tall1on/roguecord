import { addMessageExtra } from '../models/messages';
import { getMessageOrigins, getStoredEmbeds } from '../models/messageOrigins';
import { dbAll } from '../models/store';
import { webhookAvatarUrl, pictureUrl } from '../pictures';
import { embedText, toClientEmbeds } from './richEmbeds';

type Origin = Awaited<ReturnType<typeof getMessageOrigins>> extends Map<string, infer Row> ? Row : never;

const toClientWebhook = ({ webhook_id, name, avatar_url, avatar_version }: Origin) => webhook_id ? {
  id: webhook_id,
  name: name ?? 'Webhook',
  avatar_url: avatar_url ? pictureUrl(avatar_url) : avatar_version ? webhookAvatarUrl(webhook_id, avatar_version) : null
} : undefined;

const collect = <T>(entries: Iterable<readonly [string, T | undefined]>): Map<string, T> => {
  const found = new Map<string, T>();
  for (const [id, value] of entries) if (value !== undefined) found.set(id, value);
  return found;
};

const QUOTE_LENGTH = 200;

/** Adds what webhooks and bots bring along to every message clients get. */
export function registerMessageOrigins() {
  // Which webhook sent it, with the name and picture to show instead of the account's.
  addMessageExtra('webhook', async (rows) =>
    collect([...await getMessageOrigins(rows.map(({ id }) => id))].map(([id, origin]) => [id, toClientWebhook(origin)] as const)));
  // The command of a member it answers.
  addMessageExtra('command', async (rows) =>
    collect([...await getMessageOrigins(rows.map(({ id }) => id))].map(([id, { command, command_user_id }]) =>
      [id, command ? { name: command, user_id: command_user_id } : undefined] as const)));
  addMessageExtra('rich_embeds', async (rows) =>
    collect([...await getStoredEmbeds(rows.map(({ id }) => id))].map(([id, embeds]) => [id, toClientEmbeds(embeds)] as const)));
  // The same about the message it replies to, as far as a quote shows it.
  addMessageExtra('reply_origin', async (rows) => {
    const replies = rows.flatMap(({ id, reply_to_message_id }) => reply_to_message_id ? [[id, reply_to_message_id] as const] : []);
    if (!replies.length) return new Map();
    const ids = [...new Set(replies.map(([, target]) => target))];
    const origins = await getMessageOrigins(ids);
    const embeds = await getStoredEmbeds(ids);
    const bots = new Set((await dbAll<{ id: string }>(`SELECT m.id FROM messages m JOIN users u ON u.id = m.user_id
      WHERE (u.is_bot = 1 OR u.role = 'bot') AND m.id IN (SELECT value FROM json_each(?))`, [JSON.stringify(ids)])).map(({ id }) => id));
    return collect(replies.map(([id, target]) => {
      const origin = origins.get(target);
      const webhook = origin && toClientWebhook(origin);
      const text = embedText(embeds.get(target) ?? []).slice(0, QUOTE_LENGTH);
      return [id, webhook || text || bots.has(target)
        ? { ...(webhook ? { webhook } : {}), ...(text ? { text } : {}), ...(bots.has(target) ? { is_bot: true } : {}) } : undefined] as const;
    }));
  });
}
