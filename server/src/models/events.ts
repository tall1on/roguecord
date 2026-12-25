import { db, prisma } from '../db';
import type { Recurrence } from '../recurrence';
import { dbAll, dbGet, dbRun } from './store';
import { shownName } from './users';

export type EventStatus = 'planned' | 'running' | 'over' | 'cancelled';
export type EventImage = {
  image_storage_provider: 'data_dir' | 's3' | null; image_storage_key: string | null; image_storage_name: string | null; image_mime_type: string | null;
};
/** What somebody fills in. Either a channel or a location. Times are milliseconds since 1970. */
export type EventFields = {
  name: string; description: string; channel_id: string | null; location: string | null; starts_at: number; ends_at: number | null;
  time_zone: string; recurrence: Recurrence | null; reminder_minutes: number | null;
};
export type ServerEvent = EventFields & EventImage & {
  id: string; creator_id: string; first_starts_at: number; status: EventStatus; reminded_for: number | null; finished_at: number | null;
  created_at: number; interested: number;
};

/** Without an end, an event is over after this time, unless somebody ends it before. */
export const OPEN_END_MS = 12 * 60 * 60_000;
const KEPT_MS = 30 * 24 * 60 * 60_000;
const KEPT_COUNT = 50;

const SELECT = 'SELECT e.*, (SELECT COUNT(*) FROM event_interests i WHERE i.event_id = e.id) AS interested FROM events e';
const ENDS = `COALESCE(ends_at, starts_at + ${OPEN_END_MS})`;
const REMINDS = 'starts_at - reminder_minutes * 60000';
const NOT_REMINDED = "status = 'planned' AND reminder_minutes IS NOT NULL AND reminded_for IS NOT starts_at";

export const getEvents = (): Promise<ServerEvent[]> => dbAll(`${SELECT} ORDER BY e.starts_at, e.created_at`);
export const getEvent = (id: string): Promise<ServerEvent | undefined> => dbGet(`${SELECT} WHERE e.id = ?`, [id]);

export const countOpenEvents = async (creatorId?: string): Promise<number> => (await dbGet<{ events: number }>(
  `SELECT COUNT(*) AS events FROM events WHERE status IN ('planned', 'running')${creatorId ? ' AND creator_id = ?' : ''}`, creatorId ? [creatorId] : []))!.events;

/** A reminder whose time has passed already is not sent. */
const alreadyReminded = ({ starts_at, reminder_minutes }: EventFields) =>
  reminder_minutes !== null && starts_at - reminder_minutes * 60_000 <= Date.now() ? starts_at : null;

export const createEvent = async (id: string, creatorId: string, fields: EventFields, image: EventImage | null): Promise<void> => {
  await prisma.events.create({
    data: { ...fields, ...image, id, creator_id: creatorId, first_starts_at: fields.starts_at, reminded_for: alreadyReminded(fields), created_at: Date.now() }
  });
};

/** Changes an event that is still as it was in `before`. Otherwise it returns false. A new time starts the repetition again. */
export const updateEvent = async (before: ServerEvent, fields: EventFields, image: EventImage | undefined): Promise<boolean> => {
  const isNewTime = before.starts_at !== fields.starts_at || before.recurrence !== fields.recurrence || before.time_zone !== fields.time_zone;
  const isNewReminder = before.starts_at !== fields.starts_at || before.reminder_minutes !== fields.reminder_minutes;
  const { count } = await prisma.events.updateMany({
    where: { id: before.id, status: before.status, starts_at: before.starts_at },
    data: { ...fields, ...image, ...(isNewTime ? { first_starts_at: fields.starts_at } : {}), ...(isNewReminder ? { reminded_for: alreadyReminded(fields) } : {}) }
  });
  return count > 0;
};

/** Goes from one state to the next, but only if it is still in the state that was read. So nothing happens twice. */
export const changeEventStatus = async (
  { id, status, starts_at }: ServerEvent, next: { status: EventStatus; starts_at?: number; ends_at?: number | null }
): Promise<boolean> => {
  const isFinished = next.status === 'over' || next.status === 'cancelled';
  const { count } = await prisma.events.updateMany({ where: { id, status, starts_at }, data: { ...next, finished_at: isFinished ? Date.now() : null } });
  return count > 0;
};

export const claimEventReminder = async (id: string, startsAt: number): Promise<boolean> =>
  await db.run(`UPDATE events SET reminded_for = starts_at WHERE id = ? AND starts_at = ? AND ${NOT_REMINDED}`, [id, startsAt]) > 0;

export const getDueEvents = (now: number): Promise<ServerEvent[]> => dbAll(`${SELECT} WHERE (status = 'planned' AND starts_at <= ?)
  OR (status = 'running' AND ${ENDS} <= ?) OR (${NOT_REMINDED} AND ${REMINDS} <= ?) ORDER BY starts_at`, [now, now, now]);

export const getNextEventTime = async (): Promise<number | null> => (await dbGet<{ at: number | null }>(`SELECT MIN(at) AS at FROM (
  SELECT MIN(starts_at) AS at FROM events WHERE status = 'planned' UNION ALL SELECT MIN(${ENDS}) FROM events WHERE status = 'running'
  UNION ALL SELECT MIN(${REMINDS}) FROM events WHERE ${NOT_REMINDED})`))!.at;

export const deleteEvent = (id: string): Promise<void> => dbRun('DELETE FROM events WHERE id = ?', [id]);

/** Events that are over for a long time, and those whose channel is gone. */
export const getForgottenEvents = (): Promise<ServerEvent[]> => dbAll(`${SELECT} WHERE status IN ('over', 'cancelled') AND (
    finished_at < ? OR (channel_id IS NOT NULL AND channel_id NOT IN (SELECT id FROM channels))
    OR id NOT IN (SELECT id FROM events WHERE status IN ('over', 'cancelled') ORDER BY finished_at DESC LIMIT ?))`, [Date.now() - KEPT_MS, KEPT_COUNT]);

export const setEventInterest = async (eventId: string, userId: string, interested: boolean): Promise<boolean> => await db.run(interested
  ? 'INSERT OR IGNORE INTO event_interests (event_id, user_id) SELECT id, ? FROM events WHERE id = ?'
  : 'DELETE FROM event_interests WHERE user_id = ? AND event_id = ?', [userId, eventId]) > 0;

export const getInterestedEventIds = async (userId: string): Promise<string[]> =>
  (await dbAll<{ event_id: string }>('SELECT event_id FROM event_interests WHERE user_id = ?', [userId])).map(({ event_id }) => event_id);

export const getInterestedUserIds = async (eventId: string): Promise<string[]> =>
  (await dbAll<{ user_id: string }>('SELECT user_id FROM event_interests WHERE event_id = ?', [eventId])).map(({ user_id }) => user_id);

export const getEventMembers = (eventId: string, after: number, limit: number) =>
  dbAll<{ id: number; user_id: string; username: string }>(`SELECT i.rowid AS id, i.user_id, ${shownName('u')} AS username
    FROM event_interests i JOIN users u ON u.id = i.user_id WHERE i.event_id = ? AND i.rowid > ? ORDER BY i.rowid LIMIT ?`, [eventId, after, limit]);

export const setEventImageStorage = (id: string, provider: 'data_dir' | 's3', key: string | null): Promise<void> =>
  dbRun('UPDATE events SET image_storage_provider = ?, image_storage_key = ? WHERE id = ?', [provider, key, id]);
