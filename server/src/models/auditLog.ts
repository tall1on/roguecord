import type { AuditEntry } from '../audit';
import { db } from '../db';
import { dbAll, dbRun } from './store';
import { shownName } from './users';

const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 20_000;
const PRUNE_EVERY = 200;
const MAX_TEXT = 512;
const MAX_DETAILS = 8000;

export type AuditLogEntry = {
  id: number;
  actor_id: string;
  actor_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  target_name: string | null;
  reason: string | null;
  details: Record<string, unknown>;
  created_at: number;
};

export type AuditFilter = {
  /** Who did it, or whom it was done to. */
  memberId?: string;
  /** A whole action, or everything of a group such as `channel.`. */
  action?: string;
  before?: number;
};

const secretName = /passw|secret|token|credential|signature|private|^key$|(access|admin|privilege|invite|api).?key/i;

/** Features are told not to log secrets. This catches the obvious ones if one does it anyway. */
const withoutSecrets = (value: unknown, depth = 0): unknown => {
  if (!value || typeof value !== 'object') return value;
  if (depth > 5) return null;
  if (Array.isArray(value)) return value.slice(0, 200).map((entry) => withoutSecrets(entry, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key,
    secretName.test(key) && entry != null && typeof entry !== 'boolean' ? '(hidden)' : withoutSecrets(entry, depth + 1)]));
};

const text = (value: unknown, max = MAX_TEXT) => value == null || value === '' ? null : String(value).slice(0, max);

export const pruneAuditLog = async (now = Date.now(), maxEntries = MAX_ENTRIES): Promise<void> => {
  await dbRun('DELETE FROM audit_log WHERE created_at < ? OR id <= (SELECT MAX(id) FROM audit_log) - ?', [now - MAX_AGE_MS, maxEntries]);
};

let untilPrune = 0;

export const writeAuditEntry = async (entry: AuditEntry): Promise<void> => {
  let details = JSON.stringify(withoutSecrets(entry.details ?? {}));
  if (details.length > MAX_DETAILS) details = '{}';
  await dbRun(`INSERT INTO audit_log (actor_id, action, target_type, target_id, target_name, reason, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [entry.actorId, text(entry.action, 64), text(entry.targetType), text(entry.targetId),
    text(entry.targetName), text(entry.reason), details, Date.now()]);
  if (untilPrune-- > 0) return;
  untilPrune = PRUNE_EVERY;
  await pruneAuditLog();
};

const parseDetails = (value: string): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

/** The newest first. */
export const getAuditEntries = async ({ memberId, action, before }: AuditFilter, limit: number): Promise<AuditLogEntry[]> => {
  const where = ['a.created_at >= ?'];
  const params: unknown[] = [Date.now() - MAX_AGE_MS];
  if (before !== undefined) { where.push('a.id < ?'); params.push(before); }
  if (memberId) {
    where.push("(a.actor_id = ? OR (a.target_type = 'member' AND a.target_id = ?))");
    params.push(memberId, memberId);
  }
  if (action?.endsWith('.')) { where.push('substr(a.action, 1, ?) = ?'); params.push(action.length, action); }
  else if (action) { where.push('a.action = ?'); params.push(action); }
  const rows = await dbAll<Omit<AuditLogEntry, 'details'> & { details: string }>(
    `SELECT a.*, ${shownName('u')} AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ?`, [...params, limit]);
  return rows.map((row) => ({ ...row, details: parseDetails(row.details) }));
};

/** Every action that occurs, for the filter. */
export const getAuditActions = async (): Promise<string[]> =>
  (await db.all<{ action: string }>('SELECT DISTINCT action FROM audit_log ORDER BY action')).map(({ action }) => action);
