import type { AccessSnapshot } from '../../access';
import type { EventFields, ServerEvent } from '../../models';
import { isRecurrence, isTimeZone, SHORTEST_GAP_MS } from '../../recurrence';

const MAX_NAME = 100;
const MAX_DESCRIPTION = 1000;
const MAX_LOCATION = 100;
const MAX_AHEAD_MS = 2 * 366 * 24 * 60 * 60_000;
const MAX_LENGTH_MS = 14 * 24 * 60 * 60_000;
const MAX_REMINDER_MINUTES = 24 * 60;
/** Filling in the dialog takes a moment, and clocks differ. */
const TOLERANCE_MS = 2 * 60_000;

const isMoment = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const readText = (value: unknown): string | null => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : null;
const readLine = (value: unknown): string => readText(value)?.replace(/\s+/g, ' ') ?? '';

/** The event a payload describes, or what is wrong with it. `before` is the event it changes. */
export function readEventFields(payload: any, access: AccessSnapshot, userId: string, before?: ServerEvent): EventFields | string {
  const now = Date.now();
  const name = readLine(payload?.name);
  if (!name || name.length > MAX_NAME) return `The name needs 1 to ${MAX_NAME} characters`;
  const description = readText(payload.description ?? '');
  if (description === null || description.length > MAX_DESCRIPTION) return `The description can have up to ${MAX_DESCRIPTION} characters`;

  const channelId = payload.channel_id ?? null;
  const location = channelId === null ? readLine(payload.location) : null;
  if (channelId === null) {
    if (!location || location.length > MAX_LOCATION) return `The place needs 1 to ${MAX_LOCATION} characters`;
  } else {
    const channel = typeof channelId === 'string' ? access.channel(channelId) : undefined;
    if (!channel || !access.can(userId, channel.id, 'view_channel')) return 'Voice channel not found';
    if (channel.type !== 'voice' && channel.type !== 'drive') return 'Events are only possible in voice channels';
    if (channel.temporary_owner_id) return 'A temporary channel can be gone when the event starts';
  }

  const { starts_at, time_zone } = payload;
  const ends_at = payload.ends_at ?? null;
  const recurrence = payload.recurrence ?? null;
  const reminder_minutes = payload.reminder_minutes ?? null;
  if (!isMoment(starts_at) || (ends_at !== null && !isMoment(ends_at)) || !isTimeZone(time_zone)) return 'Invalid time';
  if (starts_at !== before?.starts_at) {
    if (before?.status === 'running') return 'This event has already started';
    if (starts_at < now - TOLERANCE_MS) return 'The start has to be in the future';
    if (starts_at > now + MAX_AHEAD_MS) return 'The start can be up to two years away';
  }
  if (ends_at !== null) {
    if (ends_at <= starts_at) return 'The end has to be after the start';
    if (ends_at !== before?.ends_at && ends_at <= now) return 'The end has to be in the future';
    if (ends_at - starts_at > MAX_LENGTH_MS) return 'An event can take up to two weeks';
  }
  if (recurrence !== null) {
    if (!isRecurrence(recurrence)) return 'Invalid repetition';
    if (ends_at !== null && ends_at - starts_at >= SHORTEST_GAP_MS[recurrence]) return 'The event has to end before it repeats';
  }
  if (reminder_minutes !== null && !(Number.isInteger(reminder_minutes) && reminder_minutes >= 1 && reminder_minutes <= MAX_REMINDER_MINUTES)) {
    return 'The reminder can be up to one day before';
  }
  return { name, description, channel_id: channelId, location, starts_at, ends_at, time_zone, recurrence, reminder_minutes };
}
