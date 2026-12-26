import type { HandlerMap } from '../registry';
import { recordAudit } from '../../audit';
import { setUserNickname, type User } from '../../models';
import { userHasPermission } from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import { nameProblem } from '../shared/automod';
import { broadcastSerializedUserUpdate, getResolvedUser } from '../shared/members';
import { requireLowerMember, sendError, sendTo } from '../shared/moderation';
import { getPermissionContext, requireServerPermission } from '../shared/permissionContext';

const MAX_LENGTH = 32;
const CHANGES = 5;
const WINDOW_MS = 60_000;
/** When a member changed their own nickname lately. Everybody hears of each change, so there cannot be too many. */
const recentChanges = new Map<string, number[]>();

// Control characters and those that turn the direction of the text around or cannot be seen. Joiners of emoji stay.
const invisible = /[\p{Cc}\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;

/** Null removes the nickname, undefined is not a nickname. */
const readNickname = (value: unknown): string | null | undefined => {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 1000) return undefined;
  const nickname = value.replace(/\s+/gu, ' ').replace(invisible, '').trim();
  if (!nickname) return null;
  // Something has to be left when the joiners are gone too.
  return [...nickname].length > MAX_LENGTH || !/[^\u200c\u200d\ufe00-\ufe0f\u115f\u1160\u2800\u3164\uffa0\s]/u.test(nickname) ? undefined : nickname;
};

const changesTooOften = (userId: string, now = Date.now()): boolean => {
  for (const [id, times] of recentChanges) if (times.at(-1)! <= now - WINDOW_MS) recentChanges.delete(id);
  const recent = (recentChanges.get(userId) ?? []).filter((time) => time > now - WINDOW_MS);
  if (recent.length >= CHANGES) return true;
  recentChanges.set(userId, [...recent, now]);
  return false;
};

const handleSetNickname = async (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const isOwn = payload?.user_id === undefined || payload.user_id === client.userId;
  let user: User | null;
  if (isOwn) {
    const context = await getPermissionContext(client.userId);
    if (!context || !(userHasPermission(context.roles, 'change_nickname') || userHasPermission(context.roles, 'manage_nicknames'))) {
      return sendError(client, 'You cannot change your nickname on this server');
    }
    user = context.user;
  } else {
    const context = await requireServerPermission(client, 'manage_nicknames', 'Insufficient permissions');
    user = context && await requireLowerMember(client, context, payload.user_id, 'renamed');
  }
  if (!user) return;

  let nickname = readNickname(payload?.nickname);
  if (nickname === undefined) return sendError(client, `Nicknames can have up to ${MAX_LENGTH} characters`);
  if (nickname === user.account_name) nickname = null;
  if (nickname !== (user.nickname ?? null)) {
    if (isOwn && changesTooOften(user.id)) return sendError(client, 'You changed your nickname too often. Try again in a minute');
    const problem = isOwn && nickname ? await nameProblem(nickname, user.id) : null;
    if (problem) return sendError(client, problem);
    await setUserNickname(user.id, nickname);
    if (!isOwn) await recordAudit({
      actorId: client.userId, action: 'member.nickname', targetType: 'member', targetId: user.id, targetName: user.account_name,
      details: { nickname: { from: user.nickname ?? null, to: nickname } }
    });
    await broadcastSerializedUserUpdate(await getResolvedUser(user.id));
  }
  sendTo(client, 'nickname_updated', { user_id: user.id, nickname });
};

/** Message types this module answers. */
export const nicknameHandlers: HandlerMap = { set_nickname: handleSetNickname };
