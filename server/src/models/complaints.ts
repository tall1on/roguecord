import { db } from '../db';
import { dbAll, dbGet, dbRun } from './store';
import { shownName } from './users';

const PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;
/** Complaints that were dealt with are kept for a while, to see whether somebody is reported again and again. */
const KEEP_CLOSED_MS = 180 * 24 * HOUR_MS;

export type ComplaintStatus = 'open' | 'resolved' | 'dismissed';

export type Complaint = {
  id: number;
  reporter_user_id: string;
  target_user_id: string;
  reason: string;
  channel_id: string | null;
  message_id: string | null;
  message_content: string | null;
  message_attachments: number;
  message_created_at: string | null;
  status: ComplaintStatus;
  handled_by_user_id: string | null;
  handled_at: number | null;
  created_at: number;
};

export type ComplaintWithNames = Complaint & {
  reporter_name: string | null;
  target_name: string | null;
  handler_name: string | null;
  /** Whether the reported message still exists. */
  message_exists: number;
};

export type NewComplaint = Pick<Complaint, 'reporter_user_id' | 'target_user_id' | 'reason'>
  & Partial<Pick<Complaint, 'channel_id' | 'message_id' | 'message_content' | 'message_attachments' | 'message_created_at'>>;

export const createComplaint = async (complaint: NewComplaint, now = Date.now()): Promise<'created' | 'open' | 'too_many'> => {
  const { reporter_user_id: reporter, target_user_id: target } = complaint;
  // In one statement, so that sending twice at the same moment changes nothing.
  const created = await db.run(`INSERT OR IGNORE INTO complaints (reporter_user_id, target_user_id, reason, channel_id, message_id,
      message_content, message_attachments, message_created_at, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM complaints WHERE reporter_user_id = ? AND created_at > ?) < ?`,
  [reporter, target, complaint.reason, complaint.channel_id ?? null, complaint.message_id ?? null, complaint.message_content ?? null,
    complaint.message_attachments ?? 0, complaint.message_created_at ?? null, now, reporter, now - HOUR_MS, PER_HOUR]);
  if (created) return 'created';
  const open = await dbGet("SELECT id FROM complaints WHERE reporter_user_id = ? AND target_user_id = ? AND status = 'open'", [reporter, target]);
  return open ? 'open' : 'too_many';
};

/** Nobody sees complaints about themselves, so every question names who asks. */
export const countOpenComplaints = async (viewerId: string): Promise<number> =>
  (await dbGet<{ count: number }>("SELECT COUNT(*) AS count FROM complaints WHERE status = 'open' AND target_user_id <> ?", [viewerId]))!.count;

/** The newest first. */
export const getComplaints = (viewerId: string, filter: { open: boolean; before?: number; id?: number }, limit: number) => {
  const params: unknown[] = [viewerId];
  let where = `c.target_user_id <> ? AND c.status ${filter.open ? '=' : '<>'} 'open'`;
  if (filter.before !== undefined) { where += ' AND c.id < ?'; params.push(filter.before); }
  if (filter.id !== undefined) { where += ' AND c.id = ?'; params.push(filter.id); }
  return dbAll<ComplaintWithNames>(`SELECT c.*, ${shownName('r')} AS reporter_name, ${shownName('t')} AS target_name,
      ${shownName('h')} AS handler_name, EXISTS (SELECT 1 FROM messages WHERE id = c.message_id) AS message_exists
    FROM complaints c LEFT JOIN users r ON r.id = c.reporter_user_id LEFT JOIN users t ON t.id = c.target_user_id
    LEFT JOIN users h ON h.id = c.handled_by_user_id WHERE ${where} ORDER BY c.id DESC LIMIT ?`, [...params, limit]);
};

/** False if somebody else was faster. */
export const closeComplaint = async (id: number, status: Exclude<ComplaintStatus, 'open'>, handlerId: string): Promise<boolean> => {
  const now = Date.now();
  const closed = await db.run("UPDATE complaints SET status = ?, handled_by_user_id = ?, handled_at = ? WHERE id = ? AND status = 'open'",
    [status, handlerId, now, id]);
  await dbRun("DELETE FROM complaints WHERE status <> 'open' AND handled_at < ?", [now - KEEP_CLOSED_MS]);
  return closed > 0;
};
