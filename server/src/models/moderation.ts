import crypto from 'node:crypto';
import { invalidateAccess, type MemberTimeout } from '../access';
import { db } from '../db';
import { deleteMessagesByIds } from './messages';
import { dbAll, dbGet, dbRun } from './store';
import { activeBan, shownName } from './users';

export type ModerationActionType = 'kick' | 'ban';

export type MessageDeleteMode = 'none' | 'hours' | 'all';

export interface ModerationAction {
  id: string;
  target_user_id: string;
  moderator_user_id: string;
  action_type: ModerationActionType;
  reason: string | null;
  delete_mode: MessageDeleteMode;
  delete_hours: number | null;
  blacklist_identity: number;
  blacklist_ip: number;
  target_ip: string | null;
  enforced: number;
  created_at: string;
  enforced_at: string | null;
}

export interface BanRule {
  id: string;
  target_user_id: string | null;
  target_public_key: string | null;
  target_ip: string | null;
  blacklist_identity: number;
  blacklist_ip: number;
  reason: string | null;
  moderator_user_id: string;
  active: number;
  created_at: string;
  revoked_at: string | null;
  /** Milliseconds since 1970. Null stays until somebody lifts it. */
  expires_at: number | null;
}

export interface BanWithNames extends BanRule {
  username: string | null;
  account_name: string | null;
  moderator_name: string | null;
}


/** Returns the files that belonged to the messages, and which messages went in which channel. */
export const deleteMessagesByUser = async (userId: string, mode: MessageDeleteMode, hours?: number) => {
  const byChannel = new Map<string, string[]>();
  if (mode === 'none') return { files: [], byChannel };
  const since = mode === 'hours' ? [`-${Math.max(1, Math.floor(hours || 0))} hours`] : [];
  const messages = await dbAll<{ id: string; channel_id: string }>(
    `SELECT id, channel_id FROM messages WHERE user_id = ?${since.length ? " AND created_at >= datetime('now', ?)" : ''}`, [userId, ...since]);
  for (const { id, channel_id } of messages) {
    const ids = byChannel.get(channel_id);
    if (ids) ids.push(id);
    else byChannel.set(channel_id, [id]);
  }
  return { files: await deleteMessagesByIds(messages.map(({ id }) => id)), byChannel };
};

export const createModerationAction = async (input: {
  targetUserId: string;
  moderatorUserId: string;
  actionType: ModerationActionType;
  reason?: string | null;
  deleteMode: MessageDeleteMode;
  deleteHours?: number | null;
  blacklistIdentity?: boolean;
  blacklistIp?: boolean;
  targetIp?: string | null;
  enforced?: boolean;
}): Promise<ModerationAction> => {
  const id = crypto.randomUUID();
  const enforcedValue = input.enforced ? 1 : 0;
  await dbRun(
    `
      INSERT INTO moderation_actions (
        id,
        target_user_id,
        moderator_user_id,
        action_type,
        reason,
        delete_mode,
        delete_hours,
        blacklist_identity,
        blacklist_ip,
        target_ip,
        enforced,
        enforced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE NULL END)
    `,
    [
      id,
      input.targetUserId,
      input.moderatorUserId,
      input.actionType,
      input.reason || null,
      input.deleteMode,
      input.deleteMode === 'hours' ? Math.max(1, Math.floor(input.deleteHours || 1)) : null,
      input.blacklistIdentity ? 1 : 0,
      input.blacklistIp ? 1 : 0,
      input.targetIp || null,
      enforcedValue,
      enforcedValue
    ]
  );

  return (await dbGet<ModerationAction>('SELECT * FROM moderation_actions WHERE id = ?', [id]))!;
};

export const markModerationActionEnforced = async (actionId: string): Promise<void> => {
  await dbRun('UPDATE moderation_actions SET enforced = 1, enforced_at = CURRENT_TIMESTAMP WHERE id = ?', [actionId]);
};

/** Kicks of members who were offline. Bans are checked by their rules, which can have ended since. */
export const getPendingModerationActions = async (userId: string): Promise<ModerationAction[]> => {
  return dbAll<ModerationAction>(
    "SELECT * FROM moderation_actions WHERE target_user_id = ? AND enforced = 0 AND action_type = 'kick' ORDER BY created_at ASC",
    [userId]
  );
};

export const createBanRule = async (input: {
  targetUserId?: string | null;
  targetPublicKey?: string | null;
  targetIp?: string | null;
  blacklistIdentity: boolean;
  blacklistIp: boolean;
  reason?: string | null;
  moderatorUserId: string;
  expiresAt?: number | null;
}): Promise<BanRule> => {
  const id = crypto.randomUUID();
  await dbRun(
    `
      INSERT INTO ban_rules (
        id,
        target_user_id,
        target_public_key,
        target_ip,
        blacklist_identity,
        blacklist_ip,
        reason,
        moderator_user_id,
        expires_at,
        active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `,
    [
      id,
      input.targetUserId || null,
      input.targetPublicKey || null,
      input.targetIp || null,
      input.blacklistIdentity ? 1 : 0,
      input.blacklistIp ? 1 : 0,
      input.reason || null,
      input.moderatorUserId,
      input.expiresAt ?? null
    ]
  );

  return (await dbGet<BanRule>('SELECT * FROM ban_rules WHERE id = ?', [id]))!;
};

export const getMatchingActiveBan = async (input: {
  targetUserId?: string | null;
  targetPublicKey?: string | null;
  targetIp?: string | null;
}): Promise<BanRule | undefined> => {
  const effectiveUserId = input.targetUserId || null;
  const effectivePublicKey = input.targetPublicKey || null;
  const effectiveIp = input.targetIp || null;

  return dbGet<BanRule>(
    `
      SELECT *
      FROM ban_rules
      WHERE ${activeBan}
        AND (
          (
            blacklist_identity = 1
            AND (
              (? IS NOT NULL AND target_user_id = ?)
              OR (? IS NOT NULL AND target_public_key = ?)
            )
          )
          OR (
            blacklist_ip = 1
            AND (? IS NOT NULL AND target_ip = ?)
          )
        )
      ORDER BY expires_at IS NULL DESC, expires_at DESC, created_at DESC
      LIMIT 1
    `,
    [
      effectiveUserId,
      effectiveUserId,
      effectivePublicKey,
      effectivePublicKey,
      effectiveIp,
      effectiveIp
    ]
  );
};

/** The newest first. */
export const getActiveBans = (id?: string) => dbAll<BanWithNames>(
  `SELECT b.*, ${shownName('u')} AS username, u.username AS account_name, ${shownName('m')} AS moderator_name
    FROM (SELECT *, rowid AS position FROM ban_rules WHERE ${activeBan}${id === undefined ? '' : ' AND id = ?'}) b
    LEFT JOIN users u ON u.id = b.target_user_id LEFT JOIN users m ON m.id = b.moderator_user_id
    ORDER BY b.position DESC`, id === undefined ? [] : [id]);

/** False if somebody else was faster. */
export const revokeBan = async (id: string): Promise<boolean> =>
  await db.run('UPDATE ban_rules SET active = 0, revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND active = 1', [id]) > 0;

export const setMemberTimeout = async (timeout: MemberTimeout): Promise<void> => {
  await dbRun(`INSERT INTO member_timeouts (user_id, until, reason, moderator_user_id, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET until = excluded.until, reason = excluded.reason,
      moderator_user_id = excluded.moderator_user_id, created_at = excluded.created_at`,
    [timeout.user_id, timeout.until, timeout.reason, timeout.moderator_user_id, Date.now()]);
  invalidateAccess();
};

/** False if there was none. */
export const deleteMemberTimeout = async (userId: string): Promise<boolean> => {
  const [removed] = await dbAll<{ until: number }>('DELETE FROM member_timeouts WHERE user_id = ? RETURNING until', [userId]);
  invalidateAccess();
  return !!removed && removed.until > Date.now();
};
