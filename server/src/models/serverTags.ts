import { db } from '../db';
import type { MemberTag, TagLook } from '../tags';

export type TagSettings = {
  /** Null while the server has no tag. */
  tag: TagLook | null;
  description: string;
  /** The invite for whoever clicks the tag. It can have been revoked since. */
  inviteId: string | null;
  /** Whether tags of other servers are shown. */
  showsForeign: boolean;
};

type TagRow = { tag_text: string | null; tag_emoji: string | null; tag_description: string; tag_invite_id: string | null; foreign_tags: number };

export const tagOf = ({ tag_text, tag_emoji }: Pick<TagRow, 'tag_text' | 'tag_emoji'>): TagLook | null =>
  tag_text ? { text: tag_text, emoji: tag_emoji } : null;

export const getTagSettings = async (): Promise<TagSettings> => {
  const row = await db.get<TagRow>('SELECT tag_text, tag_emoji, tag_description, tag_invite_id, foreign_tags FROM servers LIMIT 1');
  return { tag: row ? tagOf(row) : null, description: row?.tag_description ?? '', inviteId: row?.tag_invite_id ?? null, showsForeign: row?.foreign_tags !== 0 };
};

export const setTagSettings = async ({ tag, description, inviteId, showsForeign }: TagSettings): Promise<void> => {
  await db.run('UPDATE servers SET tag_text = ?, tag_emoji = ?, tag_description = ?, tag_invite_id = ?, foreign_tags = ?',
    [tag?.text ?? null, tag?.emoji ?? null, description, inviteId, Number(showsForeign)]);
};

const columns = 'server_id, text, emoji, address';

export const getMemberTags = (): Promise<(MemberTag & { user_id: string })[]> => db.all(`SELECT user_id, ${columns} FROM member_tags`);

export const getMemberTag = async (userId: string): Promise<MemberTag | null> =>
  await db.get<MemberTag>(`SELECT ${columns} FROM member_tags WHERE user_id = ?`, [userId]) ?? null;

export const setMemberTag = async (userId: string, tag: MemberTag | null): Promise<void> => {
  if (!tag) await db.run('DELETE FROM member_tags WHERE user_id = ?', [userId]);
  else await db.run(`INSERT OR REPLACE INTO member_tags (user_id, ${columns}) VALUES (?, ?, ?, ?, ?)`, [userId, tag.server_id, tag.text, tag.emoji, tag.address]);
};

/** The people who are members, and those of `onlineIds` who show that they are online. */
export const countMembers = async (onlineIds: readonly string[]): Promise<{ members: number; online: number }> =>
  (await db.get<{ members: number; online: number }>(`SELECT COUNT(*) AS members,
      COALESCE(SUM(presence_status != 'invisible' AND id IN (SELECT value FROM json_each(?))), 0) AS online
    FROM users WHERE is_bot = 0 AND must_rejoin = 0 AND COALESCE(role, '') NOT IN ('system', 'bot')`, [JSON.stringify(onlineIds)]))!;
