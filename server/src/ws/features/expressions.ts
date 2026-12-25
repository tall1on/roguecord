import crypto from 'node:crypto';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { isUnicodeEmoji } from '../../emojiText';
import { checkMedia } from '../../expressions/media';
import { EXPRESSION_KINDS, EXPRESSION_RULES, type ExpressionKind, nameRule, readExpressionName, stickerText } from '../../expressions/rules';
import { filterMessage } from '../../messages/filters';
import {
  addExpression, countExpressions, createExpressionId, createMessage, deleteExpression, type Expression, getExpression, getExpressions,
  isExpressionNameTaken, markChannelReadUpToMessage, setMessageSticker, updateExpression
} from '../../models';
import { rolesIncludeAdmin } from '../../permissions';
import { expressionUrl, removeExpressionFile, saveExpressionFile } from '../../storage/expressionFiles';
import { type ClientConnection, connectionManager } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { postingProblem, sendError } from '../shared/channelAccess';
import { storeFile } from '../shared/files';
import { isId, moderatableAuthors, replyProblem, requireMessageChannel } from '../shared/messageTargets';
import { requestIdOf, sendTo } from '../shared/moderation';
import { requireServerPermission } from '../shared/permissionContext';
import { publishMessage } from '../shared/publish';
import { claimSlowmode } from '../shared/slowmode';

const NOUNS: Record<ExpressionKind, string> = { emoji: 'emoji', sticker: 'sticker', sound: 'sound' };

const toClient = (entry: Expression) => ({
  id: entry.id,
  kind: entry.kind,
  name: entry.name,
  emoji: entry.emoji,
  volume: entry.volume,
  animated: entry.animated === 1,
  url: expressionUrl(entry.storage_name),
  creator_id: entry.creator_id
});

const requireManager = (client: ClientConnection) =>
  requireServerPermission(client, 'manage_expressions', 'You cannot change emoji, stickers and sounds');

/** The emoji, sticker or sound of a payload, if this member may change it: an own one, or one of somebody below them. */
async function requireOwn(client: ClientConnection, payload: any): Promise<Expression | null> {
  if (!await requireManager(client)) return null;
  const entry = isId(payload?.id) ? await getExpression(payload.id) : undefined;
  if (!entry) {
    sendError(client, 'This does not exist any more');
    return null;
  }
  const access = await getAccess();
  const userId = client.userId!;
  if (rolesIncludeAdmin(access.rolesOf(userId)) || (await moderatableAuthors(access, userId, [entry.creator_id])).size) return entry;
  sendError(client, `You can only change your own and those of members below your highest role`);
  return null;
}

type Settings = Pick<Expression, 'name' | 'emoji' | 'volume'>;

/** What a member can choose. Fields that are missing stay as they are. Returns the problem if something is wrong. */
async function readSettings(kind: ExpressionKind, payload: any, current: Settings, id?: string): Promise<Settings | string> {
  const name = payload.name === undefined && id ? current.name : readExpressionName(kind, payload.name);
  if (!name) return nameRule(kind);
  let { emoji, volume } = current;
  if (kind !== 'emoji' && payload.emoji !== undefined) {
    if (payload.emoji !== null && (typeof payload.emoji !== 'string' || !isUnicodeEmoji(payload.emoji))) return 'Choose an emoji';
    emoji = payload.emoji;
  }
  if (kind === 'sound' && payload.volume !== undefined) {
    if (!Number.isInteger(payload.volume) || payload.volume < 1 || payload.volume > 100) return 'The volume goes from 1 to 100';
    volume = payload.volume;
  }
  if (await isExpressionNameTaken(kind, name, id)) return `There is already ${kind === 'emoji' ? 'an emoji' : `a ${NOUNS[kind]}`} called ${name}`;
  return { name, emoji, volume };
}

/** Tells everybody, and whoever asked for it. */
function announce(client: ClientConnection, payload: any, entry: Expression) {
  const expression = toClient(entry);
  connectionManager.broadcastToAuthenticated({ type: 'expression_updated', payload: { expression } });
  sendTo(client, 'expression_saved', { request_id: requestIdOf(payload), expression });
}

const handleGet = async (client: ClientConnection) => {
  if (!client.userId) return;
  sendTo(client, 'expressions_list', { expressions: (await getExpressions()).map(toClient) });
};

const handleCreate = async (client: ClientConnection, payload: any) => {
  if (!await requireManager(client)) return;
  const kind = payload?.kind as ExpressionKind;
  if (!EXPRESSION_KINDS.includes(kind)) return sendError(client, 'Invalid file');
  const { bytes, count } = EXPRESSION_RULES[kind];
  const settings = await readSettings(kind, payload, { name: '', emoji: null, volume: 100 });
  if (typeof settings === 'string') return sendError(client, settings);
  const full = `This server already has ${count} ${NOUNS[kind]}${kind === 'emoji' ? '' : 's'}, which is the limit`;
  if (await countExpressions(kind) >= count) return sendError(client, full);
  if (typeof payload.data_base64 !== 'string' || payload.data_base64.length > Math.ceil(bytes / 3) * 4) {
    return sendError(client, `The file can have at most ${bytes / 1024} KB`);
  }
  const data = Buffer.from(payload.data_base64, 'base64');
  const media = checkMedia(kind, data);
  if (typeof media === 'string') return sendError(client, media);

  await storeFile(client, async () => {
    const id = createExpressionId();
    const hash = crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
    const file = await saveExpressionFile(`${id}-${hash}.${media.extension}`, data, media.mimeType);
    let isAdded = false;
    try {
      isAdded = await addExpression({
        ...settings, ...file, id, kind, animated: media.animated ? 1 : 0, mime_type: media.mimeType, size_bytes: data.length, creator_id: client.userId!
      }, count);
    } finally {
      if (!isAdded) await removeExpressionFile(file);
    }
    // Somebody else took the name or the last place meanwhile.
    if (!isAdded) return sendError(client, await countExpressions(kind) >= count ? full : `The name ${settings.name} was just taken`);
    announce(client, payload, (await getExpression(id))!);
    await recordAudit({ actorId: client.userId!, action: `${kind}.create`, targetType: kind, targetId: id, targetName: settings.name });
  });
};

const handleUpdate = async (client: ClientConnection, payload: any) => {
  const entry = await requireOwn(client, payload);
  if (!entry) return;
  const settings = await readSettings(entry.kind, payload, entry, entry.id);
  if (typeof settings === 'string') return sendError(client, settings);
  const changed = (['name', 'emoji', 'volume'] as const).filter((field) => settings[field] !== entry[field]);
  if (changed.length && !await updateExpression(entry.id, settings)) return sendError(client, 'This was just changed or deleted by somebody else');
  announce(client, payload, { ...entry, ...settings });
  if (!changed.length) return;
  await recordAudit({
    actorId: client.userId!, action: `${entry.kind}.update`, targetType: entry.kind, targetId: entry.id, targetName: settings.name,
    details: Object.fromEntries(changed.map((field) => [field, { from: entry[field], to: settings[field] }]))
  });
};

const handleDelete = async (client: ClientConnection, payload: any) => {
  const entry = await requireOwn(client, payload);
  if (!entry) return;
  // While files are being moved, the move would bring the file back.
  await storeFile(client, async () => {
    if (await deleteExpression(entry.id)) {
      connectionManager.broadcastToAuthenticated({ type: 'expression_deleted', payload: { id: entry.id } });
      await removeExpressionFile(entry);
      await recordAudit({ actorId: client.userId!, action: `${entry.kind}.delete`, targetType: entry.kind, targetId: entry.id, targetName: entry.name });
    }
    sendTo(client, 'expression_removed', { request_id: requestIdOf(payload), id: entry.id });
  });
};

/**
 * A sticker is a message of its own. It needs the right to write, but not the one to attach files: the picture was
 * chosen by somebody who may manage stickers. Its text names it for everything that cannot show pictures.
 */
const handleSendSticker = async (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const { userId } = client;
  const target = await requireMessageChannel(client, payload?.channel_id);
  if (!target) return;
  const { channel } = target;
  const replyTo = payload.reply_to_message_id ?? null;
  const problem = await postingProblem(userId, channel, false) ?? await replyProblem(userId, channel.id, replyTo);
  if (problem) return sendError(client, problem);
  const sticker = isId(payload.sticker_id) ? await getExpression(payload.sticker_id) : undefined;
  if (sticker?.kind !== 'sticker') return sendError(client, 'This sticker does not exist any more');

  const content = stickerText(sticker.name);
  const refusal = await filterMessage({ userId, channelId: channel.id, content, fileNames: [], isEdit: false })
    ?? await claimSlowmode(userId, channel.id);
  if (refusal) return sendError(client, refusal);

  const message = await createMessage(channel.id, userId, content, replyTo);
  await setMessageSticker(message.id, sticker.id);
  await markChannelReadUpToMessage({ userId, channelId: channel.id, messageId: message.id, messageCreatedAt: message.created_at });
  await publishMessage(message);
};

/** Message types this module answers. */
export const expressionHandlers: HandlerMap = {
  get_expressions: handleGet,
  create_expression: handleCreate,
  update_expression: handleUpdate,
  delete_expression: handleDelete,
  send_sticker: handleSendSticker
};
