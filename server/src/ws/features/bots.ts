import type { Handler, HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { createAttemptLimit } from '../../attemptLimit';
import { recordAudit } from '../../audit';
import {
  type Bot, createBot, getBot, getBots, getMatchingActiveBan, getServerRoles, getUserById, getUserServerRoles, markBotUsed, setBotToken,
  setUserServerRoles, updateUserLastIp, updateUserProfile, type User
} from '../../models';
import { cleanName } from '../../names';
import { ALL_USERS_ROLE_KEY, canGrantRoles, getHighestRolePosition, rolesIncludeAdmin, userHasPermission } from '../../permissions';
import { createRateLimit } from '../../rateLimit';
import { createToken, hashToken, isToken } from '../../secrets';
import { type ParsedUserAvatarDataUrl, parseUserAvatarDataUrl } from '../../storage/userAvatarStorage';
import { type ClientConnection, connectionManager } from '../connectionManager';
import { removeBot } from '../shared/bots';
import { broadcastPresenceUpdate, broadcastSerializedUserUpdate, getResolvedUser, persistUserAvatar } from '../shared/members';
import { isId } from '../shared/messageTargets';
import { requireServerPermission } from '../shared/permissionContext';
import { reply, replyError } from '../shared/reply';
import { authError, exclusively, finishAuthentication } from './auth';
import { normalizeIp } from './moderation';

const MAX_BOTS = 50;
const MAX_NAME = 32;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

type Context = NonNullable<Awaited<ReturnType<typeof requireServerPermission>>>;

// --- Signing in ---

const wrongTokens = createAttemptLimit({ max: 20, windowMs: 10 * 60_000 });
/** A bot that ends right after its start and is started again must not keep the server busy. */
const signIns = createRateLimit({ max: 30, windowMs: 5 * 60_000 });

/** The id finds the bot, so that the stored hashes need no search. */
const writeToken = (userId: string, secret: string) => `rcbot_${userId.replaceAll('-', '')}_${secret}`;
function readToken(value: unknown): { userId: string; secret: string } | null {
  const match = typeof value === 'string' ? /^rcbot_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})_([\w-]{43})$/.exec(value.trim()) : null;
  return match && { userId: match.slice(1, 6).join('-'), secret: match[6]! };
}

/** The bot a token belongs to, or why it cannot be used from this address. */
export async function findBotByToken(value: unknown, address: string | undefined): Promise<{ bot: Bot; user: User } | string> {
  if (!wrongTokens.start(address)) return 'Too many attempts. Try again in a few minutes.';
  const token = readToken(value);
  const bot = token && await getBot(token.userId);
  const user = bot && await getUserById(bot.user_id);
  if (!token || !bot || !user || !isToken(token.secret, bot.token_hash)) return 'This token does not work';
  wrongTokens.succeed(address);
  if (await getMatchingActiveBan({ targetUserId: user.id, targetPublicKey: user.public_key, targetIp: normalizeIp(address) })) return 'Banned';
  return { bot, user };
}

/** Remembers when and from where a bot was here. False if it is gone. */
export async function noteBotUse(user: User, address: string | undefined): Promise<boolean> {
  if (!await updateUserLastIp(user.id, normalizeIp(address), user.public_key)) return false;
  await markBotUsed(user.id);
  return true;
}

const handleBotSignIn: Handler = async (client, payload: { token?: unknown }) => {
  if (client.userId || client.watcherId) return authError(client, 'Already signed in');
  const found = await findBotByToken(payload?.token, client.ipAddress);
  if (typeof found === 'string') return authError(client, found);
  const { user } = found;
  if (signIns.claim(user.id)) return authError(client, 'This bot connects too often. Try again in a few minutes.');
  if (!await noteBotUse(user, client.ipAddress)) return authError(client);
  client.isBot = true;
  connectionManager.setUserId(client, user.id);
  await finishAuthentication(client, user, false);
};

// --- Settings ---

const describeBot = async (bot: Bot & { commands?: number }) => ({
  id: bot.user_id,
  user: await getResolvedUser(bot.user_id),
  owner_name: (await getUserById(bot.owner_id))?.username ?? null,
  created_at: bot.created_at,
  last_used_at: bot.last_used_at,
  online: connectionManager.isUserConnected(bot.user_id),
  commands: bot.commands ?? 0
});

const sendBots = async (client: ClientConnection) => reply(client, 'bots_list', { bots: await Promise.all((await getBots()).map(describeBot)), limit: MAX_BOTS });

/** Undefined without a picture in the payload, null to remove it. Throws what to tell the client. */
function readAvatar(value: unknown): ParsedUserAvatarDataUrl | null | undefined {
  if (value === undefined || value === null) return value;
  const avatar = parseUserAvatarDataUrl(value, MAX_AVATAR_BYTES * 2);
  if (!avatar || avatar.buffer.length > MAX_AVATAR_BYTES) throw new Error('The picture must be a PNG, JPG or GIF with at most 2 MB');
  return avatar;
}

type Profile = { name?: string; avatar?: ParsedUserAvatarDataUrl | null };
function readProfile(client: ClientConnection, payload: Record<string, unknown> | undefined): Profile | null {
  try {
    const avatar = readAvatar(payload?.avatar);
    if (payload?.name === undefined) return { avatar };
    const name = typeof payload.name === 'string' ? cleanName(payload.name) : '';
    if (name.length < 1 || name.length > MAX_NAME) throw new Error(`The name must have 1 to ${MAX_NAME} characters`);
    return { name, avatar };
  } catch (error) {
    replyError(client, error instanceof Error ? error.message : 'Invalid bot');
    return null;
  }
}

/**
 * Finds a bot somebody wants to change. It must be below them, like a member they moderate.
 */
async function requireBot(client: ClientConnection, payload: { bot_id?: unknown } | undefined): Promise<{ context: Context; bot: Bot; user: User } | null> {
  const context = await requireServerPermission(client, 'manage_bots', 'You cannot manage bots');
  if (!context) return null;
  const bot = isId(payload?.bot_id) ? await getBot(payload.bot_id) : undefined;
  const user = bot && await getUserById(bot.user_id);
  if (!bot || !user) replyError(client, 'Bot not found');
  else if (!rolesIncludeAdmin(context.roles)
    && getHighestRolePosition(await getUserServerRoles(context.serverId, user.id, user.role)) >= getHighestRolePosition(context.roles)) {
    replyError(client, 'You can only change bots below your highest role');
  } else return { context, bot, user };
  return null;
}

/** Whoever has the token of a bot can do everything it can, so making a new one needs the same rights everywhere. */
async function hasRightsOf(userId: string, botId: string): Promise<boolean> {
  const access = await getAccess();
  if (rolesIncludeAdmin(access.rolesOf(userId))) return true;
  const covers = (own: ReadonlySet<string>, theirs: ReadonlySet<string>) => [...theirs].every((permission) => own.has(permission));
  return covers(access.serverPermissions(userId), access.serverPermissions(botId))
    && access.channels.every(({ id }) => covers(access.channelPermissions(userId, id), access.channelPermissions(botId, id)));
}

const saveAvatar = async (user: User, avatar: ParsedUserAvatarDataUrl | null) =>
  updateUserProfile({ id: user.id, ...await persistUserAvatar({ userId: user.id, parsedAvatar: avatar, existingUser: user }) });

const handleCreateBot = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const context = await requireServerPermission(client, 'manage_bots', 'You cannot create bots');
  if (!context) return;
  const profile = readProfile(client, payload);
  if (!profile) return;
  if (!profile.name) return replyError(client, 'The bot needs a name');
  const roleIds: unknown = payload.role_ids ?? [];
  if (!Array.isArray(roleIds) || roleIds.length > 100 || !roleIds.every(isId)) return replyError(client, 'Invalid roles');
  const roles = (await getServerRoles(context.serverId)).filter(({ id }) => roleIds.includes(id));
  if (roles.length !== new Set(roleIds).size || roles.some(({ key }) => key === ALL_USERS_ROLE_KEY)) return replyError(client, 'Role not found');
  if (roles.length && !(userHasPermission(context.roles, 'manage_roles') && canGrantRoles(context.roles, roles))) {
    return replyError(client, 'You can only give roles below your highest role with permissions you already have');
  }
  if ((await getBots()).length >= MAX_BOTS) return replyError(client, `A server can have at most ${MAX_BOTS} bots`);

  const secret = createToken();
  const user = await createBot(profile.name, hashToken(secret), context.user.id);
  if (profile.avatar) await saveAvatar(user, profile.avatar);
  if (roles.length) await setUserServerRoles(context.serverId, user.id, roles.map(({ id }) => id));
  await recordAudit({
    actorId: context.user.id, action: 'bot.create', targetType: 'member', targetId: user.id, targetName: user.username,
    details: roles.length ? { roles: roles.map(({ name }) => name) } : {}
  });
  reply(client, 'bot_created', { bot: await describeBot((await getBot(user.id))!), token: writeToken(user.id, secret) });
  await broadcastPresenceUpdate(user.id);
};

const handleUpdateBot = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const found = await requireBot(client, payload);
  if (!found) return;
  const { context, bot, user } = found;
  const { name, avatar } = readProfile(client, payload) ?? {};
  if (name === undefined && avatar === undefined) return;
  if (name !== undefined) await updateUserProfile({ id: user.id, username: name });
  if (avatar !== undefined) await saveAvatar(user, avatar);
  await recordAudit({
    actorId: context.user.id, action: 'bot.update', targetType: 'member', targetId: user.id, targetName: user.username,
    details: { ...(name !== undefined && name !== user.account_name ? { name: { from: user.account_name, to: name } } : {}), ...(avatar !== undefined ? { picture: avatar ? 'changed' : 'removed' } : {}) }
  });
  reply(client, 'bot_updated', { bot: await describeBot(bot) });
  await broadcastSerializedUserUpdate(await getResolvedUser(user.id));
};

/** Ends the connections of a bot. The code tells it that connecting again is no use. */
function disconnectBot(botId: string, reason: string) {
  for (const client of connectionManager.getClients()) if (client.userId === botId && client.isBot) client.ws.close(4003, reason);
}

const handleResetToken = async (client: ClientConnection, payload: { bot_id?: unknown }) => {
  const found = await requireBot(client, payload);
  if (!found) return;
  const { context, bot, user } = found;
  if (!await hasRightsOf(context.user.id, user.id)) return replyError(client, 'This bot can do more than you, so you cannot get its token');
  const secret = createToken();
  await setBotToken(bot.user_id, hashToken(secret), context.user.id);
  disconnectBot(user.id, 'The token was replaced');
  await recordAudit({ actorId: context.user.id, action: 'bot.token', targetType: 'member', targetId: user.id, targetName: user.username });
  reply(client, 'bot_token', { bot_id: user.id, token: writeToken(user.id, secret) });
};

const handleDeleteBot = async (client: ClientConnection, payload: { bot_id?: unknown }) => {
  const found = await requireBot(client, payload);
  if (!found) return;
  const { context, user } = found;
  await removeBot(user.id);
  disconnectBot(user.id, 'The bot was deleted');
  connectionManager.broadcastToAuthenticated({ type: 'member_removed', payload: { actionType: 'kick', deleteMode: 'none', deleteHours: null, userId: user.id } });
  await recordAudit({ actorId: context.user.id, action: 'bot.delete', targetType: 'member', targetId: user.id, targetName: user.username });
  reply(client, 'bot_deleted', { bot_id: user.id });
};

const handleGetBots = async (client: ClientConnection) => {
  if (await requireServerPermission(client, 'manage_bots', 'You cannot manage bots')) await sendBots(client);
};

/** Message types this module answers. */
export const botHandlers: HandlerMap = {
  'auth:bot': exclusively(handleBotSignIn),
  get_bots: handleGetBots,
  create_bot: handleCreateBot,
  update_bot: handleUpdateBot,
  reset_bot_token: handleResetToken,
  delete_bot: handleDeleteBot
};
