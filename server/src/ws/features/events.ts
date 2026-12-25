import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { getAccess, type AccessSnapshot } from '../../access';
import { createAttemptLimit } from '../../attemptLimit';
import { recordAudit } from '../../audit';
import {
  changeEventStatus, claimEventReminder, countOpenEvents, createEvent, deleteEvent, type EventImage, type EventStatus, getDueEvents, getEvent, getEventMembers,
  getEvents, getForgottenEvents, getInterestedEventIds, getInterestedUserIds, getNextEventTime, getUserById, OPEN_END_MS, type ServerEvent, setEventInterest,
  updateEvent
} from '../../models';
import { nextStart } from '../../recurrence';
import { createSchedule } from '../../schedule';
import { connectionManager, type ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { sendError } from '../shared/channelAccess';
import { createCombiner } from '../shared/combine';
import { deleteEventImage, getEventImageUrl, NO_EVENT_IMAGE, parseEventImage, storeEventImage } from '../shared/eventImages';
import { readEventFields } from '../shared/eventInput';
import { storeFile } from '../shared/files';
import { isId, moderatableAuthors } from '../shared/messageTargets';
import { readCursor, requestIdOf, sendTo } from '../shared/moderation';
import { announceEvent } from '../watch';

const MAX_OPEN = 100;
const MAX_OPEN_PER_MEMBER = 10;
const MAX_EARLY_MS = 12 * 60 * 60_000;
const MEMBERS_PER_PAGE = 50;
const UPDATE_INTERVAL_MS = 1000;

const creations = createAttemptLimit({ max: 10, windowMs: 60 * 60_000 });
const changes = createAttemptLimit({ max: 40, windowMs: 10 * 60_000 });
const interests = createAttemptLimit({ max: 40, windowMs: 60_000 });

const NOT_FOUND = 'Event not found';

type Notice = 'start' | 'reminder' | 'cancelled';

const canSee = (access: AccessSnapshot, userId: string, { channel_id }: Pick<ServerEvent, 'channel_id'>) =>
  channel_id === null || access.can(userId, channel_id, 'view_channel');
const canCreate = (access: AccessSnapshot, userId: string) =>
  access.serverPermissions(userId).has('create_events') || access.serverPermissions(userId).has('manage_events');

const toView = async (event: ServerEvent) => {
  const { image_storage_provider: _p, image_storage_key: _k, image_storage_name: _n, image_mime_type: _m, reminded_for: _r, ...view } = event;
  return { ...view, image_url: await getEventImageUrl(event) };
};

/** Tells everybody who can see the event, and those who no longer can that it is gone. */
async function publishEvent(event: ServerEvent, before = event) {
  const updated = JSON.stringify({ type: 'event_updated', payload: { event: await toView(event) } });
  const removed = JSON.stringify({ type: 'event_removed', payload: { event_id: event.id } });
  const access = await getAccess();
  for (const { ws, userId } of connectionManager.getClients()) {
    if (!userId || ws.readyState !== WebSocket.OPEN) continue;
    if (canSee(access, userId, event)) ws.send(updated);
    else if (canSee(access, userId, before)) ws.send(removed);
  }
}

const publishInterest = createCombiner('an event', UPDATE_INTERVAL_MS, async (id) => {
  const event = await getEvent(id);
  if (!event) return;
  const access = await getAccess();
  const data = JSON.stringify({ type: 'event_interest', payload: { event_id: id, interested: event.interested } });
  for (const { ws, userId } of connectionManager.getClients()) {
    if (userId && ws.readyState === WebSocket.OPEN && canSee(access, userId, event)) ws.send(data);
  }
});

/** Tells those who are interested. Whether that is shown is up to their apps, which know their settings. */
async function notifyInterested(event: ServerEvent, kind: Notice, except?: string) {
  const access = await getAccess();
  const users = new Set((await getInterestedUserIds(event.id)).filter((id) => id !== except && canSee(access, id, event)));
  const data = JSON.stringify({ type: 'event_notice', payload: { kind, event: await toView(event) } });
  for (const { ws, userId } of connectionManager.getClients()) {
    if (userId && users.has(userId) && ws.readyState === WebSocket.OPEN) ws.send(data);
  }
  announceEvent(users, {
    kind, id: event.id, name: event.name, starts_at: event.starts_at, channel_id: event.channel_id,
    channel: event.channel_id === null ? null : access.channel(event.channel_id)?.name ?? null, location: event.location
  });
}

async function publishCurrent(id: string, before?: ServerEvent): Promise<ServerEvent | undefined> {
  const event = await getEvent(id);
  if (event) await publishEvent(event, before);
  return event;
}

// --- Time ---

const endOf = ({ starts_at, ends_at }: ServerEvent) => ends_at ?? starts_at + OPEN_END_MS;

/** An event that repeats goes on to its next time that is not over yet. Any other event is over. */
async function finishEvent(event: ServerEvent, now = Date.now()): Promise<boolean> {
  const { starts_at, ends_at, recurrence, time_zone, first_starts_at } = event;
  let next: Parameters<typeof changeEventStatus>[1] = { status: 'over' };
  if (recurrence) {
    const start = nextStart({ first: first_starts_at, timeZone: time_zone, recurrence }, Math.max(starts_at, now - (endOf(event) - starts_at)));
    next = { status: 'planned', starts_at: start, ends_at: ends_at === null ? null : start + (ends_at - starts_at) };
  }
  if (!await changeEventStatus(event, next)) return false;
  await publishCurrent(event.id);
  return true;
}

async function startEvent(event: ServerEvent, except?: string): Promise<boolean> {
  if (!await changeEventStatus(event, { status: 'running' })) return false;
  const running = await publishCurrent(event.id);
  if (running) await notifyInterested(running, 'start', except);
  return true;
}

async function forgetOldEvents() {
  for (const event of await getForgottenEvents()) {
    await deleteEvent(event.id);
    await deleteEventImage(event);
    await publishRemoved(event);
  }
}

async function runDueEvents() {
  const now = Date.now();
  for (const event of await getDueEvents(now)) {
    if (event.status === 'running' || endOf(event) <= now) await finishEvent(event, now);
    else if (event.starts_at <= now) await startEvent(event);
    else if (await claimEventReminder(event.id, event.starts_at)) await notifyInterested(event, 'reminder');
  }
  await forgetOldEvents();
}

const schedule = createSchedule('events', { next: getNextEventTime, run: runDueEvents });

/** Starts, ends and repeats events on time, also what was missed while the server did not run. */
export const startEvents = (): Promise<void> => schedule.runNow();

// --- Messages of clients ---

const handleGetEvents = async (client: ClientConnection, payload: any) => {
  const { userId } = client;
  if (!userId) return;
  const access = await getAccess();
  const events = (await getEvents()).filter((event) => canSee(access, userId, event));
  sendTo(client, 'events_list', {
    request_id: requestIdOf(payload), events: await Promise.all(events.map(toView)), interested_ids: await getInterestedEventIds(userId)
  });
};

/** The event a payload names, if the client can see it. */
const requireEvent = async (client: ClientConnection, payload: any): Promise<{ access: AccessSnapshot; event: ServerEvent; userId: string } | null> => {
  const { userId } = client;
  if (!userId) return null;
  const event = isId(payload?.event_id) ? await getEvent(payload.event_id) : undefined;
  const access = await getAccess();
  if (event && canSee(access, userId, event)) return { access, event, userId };
  sendError(client, NOT_FOUND);
  return null;
};

/** The event a payload names, if the client may change it: an own one, or one of a lower member. */
const requireOwnEvent = async (client: ClientConnection, payload: any) => {
  const target = await requireEvent(client, payload);
  if (!target) return null;
  const { access, event, userId } = target;
  if (event.creator_id === userId ? !canCreate(access, userId) : !access.serverPermissions(userId).has('manage_events')) {
    sendError(client, 'Insufficient permissions to change this event');
  } else if (!(await moderatableAuthors(access, userId, [event.creator_id])).size) {
    sendError(client, 'You can only change events of members below your highest role');
  } else if (!changes.start(userId)) sendError(client, 'You change events too often. Try again in a few minutes');
  else return target;
  return null;
};

/** `isAlways` also notes what members did with their own events. */
const audit = async (userId: string, action: string, event: ServerEvent, isAlways = false) => {
  if (event.creator_id === userId && !isAlways) return;
  await recordAudit({
    actorId: userId, action: `event.${action}`, targetType: 'event', targetId: event.id, targetName: event.name,
    details: {
      ...(event.channel_id ? { channel_id: event.channel_id } : {}),
      ...(event.creator_id === userId ? {} : { creator_id: event.creator_id, creator_name: (await getUserById(event.creator_id))?.username ?? null })
    }
  });
};

/** The new picture of a payload, null to have none, undefined to leave it as it is, or what is wrong with it. */
const readImage = (value: unknown) => value === undefined || value === null ? value : parseEventImage(value);

const handleCreateEvent = async (client: ClientConnection, payload: any) => {
  const { userId } = client;
  if (!userId) return;
  const access = await getAccess();
  if (!canCreate(access, userId)) return sendError(client, 'You cannot create events on this server');
  const fields = readEventFields(payload, access, userId);
  if (typeof fields === 'string') return sendError(client, fields);
  const image = readImage(payload.image);
  if (typeof image === 'string') return sendError(client, image);
  if (await countOpenEvents() >= MAX_OPEN) return sendError(client, `This server has ${MAX_OPEN} planned events already`);
  if (!access.serverPermissions(userId).has('manage_events') && await countOpenEvents(userId) >= MAX_OPEN_PER_MEMBER) {
    return sendError(client, `You can have ${MAX_OPEN_PER_MEMBER} planned events`);
  }
  if (!creations.start(userId)) return sendError(client, 'You created many events. Try again later');

  const id = crypto.randomUUID();
  const stored = image ? await storeEventImage(image) : null;
  try {
    await createEvent(id, userId, fields, stored);
  } catch (error) {
    if (stored) await deleteEventImage(stored);
    throw error;
  }
  await setEventInterest(id, userId, true);
  connectionManager.sendToUser(userId, { type: 'event_interest_set', payload: { event_id: id, interested: true } });
  const event = await publishCurrent(id);
  sendTo(client, 'event_saved', { request_id: requestIdOf(payload), event_id: id });
  if (event) await audit(userId, 'create', event, true);
  void schedule.update();
};

const handleUpdateEvent = async (client: ClientConnection, payload: any) => {
  const target = await requireOwnEvent(client, payload);
  if (!target) return;
  const { access, event, userId } = target;
  if (event.status !== 'planned' && event.status !== 'running') return sendError(client, 'This event is over');
  const fields = readEventFields(payload, access, userId, event);
  if (typeof fields === 'string') return sendError(client, fields);
  const image = readImage(payload.image);
  if (typeof image === 'string') return sendError(client, image);

  const stored: EventImage | undefined = image ? await storeEventImage(image) : image === null ? NO_EVENT_IMAGE : undefined;
  if (!await updateEvent(event, fields, stored)) {
    if (stored) await deleteEventImage(stored);
    return sendError(client, 'The event changed in the meantime. Try again');
  }
  if (stored) await deleteEventImage(event);
  await publishCurrent(event.id, event);
  sendTo(client, 'event_saved', { request_id: requestIdOf(payload), event_id: event.id });
  await audit(userId, 'update', event);
  void schedule.update();
};

/** Starts an event a bit early, ends it, leaves out its next time, or cancels it with all its times. */
const handleSetStatus = async (client: ClientConnection, payload: any) => {
  const target = await requireOwnEvent(client, payload);
  if (!target) return;
  const { event, userId } = target;
  const { action } = payload;
  const done = async (needed: EventStatus[], change: () => Promise<boolean>) => {
    if (!needed.includes(event.status) || !await change()) return sendError(client, 'This event is in another state now');
    sendTo(client, 'event_saved', { request_id: requestIdOf(payload), event_id: event.id });
    await audit(userId, action, event);
    void schedule.update();
  };
  if (action === 'start') {
    if (event.starts_at - Date.now() > MAX_EARLY_MS) return sendError(client, 'An event can start up to 12 hours early. Change its time instead');
    return done(['planned'], () => startEvent(event, userId));
  }
  if (action === 'end') return done(['running'], () => finishEvent(event));
  if (action === 'skip' && event.recurrence) {
    return done(['planned'], async () => {
      if (!await finishEvent(event)) return false;
      await notifyInterested(event, 'cancelled', userId);
      return true;
    });
  }
  if (action === 'cancel') {
    return done(['planned', 'running'], async () => {
      if (!await changeEventStatus(event, { status: 'cancelled' })) return false;
      await publishCurrent(event.id);
      await notifyInterested(event, 'cancelled', userId);
      return true;
    });
  }
  sendError(client, 'Invalid action');
};

async function publishRemoved(event: ServerEvent) {
  const access = await getAccess();
  for (const client of connectionManager.getClients()) {
    if (client.userId && client.ws.readyState === WebSocket.OPEN && canSee(access, client.userId, event)) sendTo(client, 'event_removed', { event_id: event.id });
  }
}

/** Only for events that are over. Others are cancelled first, so that people hear of it. */
const handleDeleteEvent = async (client: ClientConnection, payload: any) => {
  const target = await requireOwnEvent(client, payload);
  if (!target) return;
  const { event, userId } = target;
  if (event.status === 'planned' || event.status === 'running') return sendError(client, 'Cancel the event first');
  await deleteEvent(event.id);
  await deleteEventImage(event);
  await publishRemoved(event);
  await audit(userId, 'delete', event);
};

const handleSetInterest = async (client: ClientConnection, payload: any) => {
  const target = await requireEvent(client, payload);
  if (!target) return;
  const { access, event, userId } = target;
  const { interested } = payload;
  if (typeof interested !== 'boolean') return sendError(client, 'Invalid event');
  if (access.timeoutOf(userId)) return sendError(client, 'You cannot do this while you are timed out');
  if (interested && event.status !== 'planned' && event.status !== 'running') return sendError(client, 'This event is over');
  if (!interests.start(userId)) return sendError(client, 'Too many changes. Wait a moment');
  const changed = await setEventInterest(event.id, userId, interested);
  connectionManager.sendToUser(userId, { type: 'event_interest_set', payload: { event_id: event.id, interested } });
  if (changed) publishInterest(event.id);
};

const handleGetMembers = async (client: ClientConnection, payload: any) => {
  const target = await requireEvent(client, payload);
  if (!target) return;
  const rows = await getEventMembers(target.event.id, readCursor(payload.after) ?? 0, MEMBERS_PER_PAGE + 1);
  const members = rows.slice(0, MEMBERS_PER_PAGE);
  sendTo(client, 'event_members', {
    request_id: requestIdOf(payload), event_id: target.event.id, members, next: rows.length > members.length ? members.at(-1)!.id : null
  });
};

/** Message types this module answers. */
export const eventHandlers: HandlerMap = {
  get_events: handleGetEvents,
  create_event: (client, payload) => storeFile(client, () => handleCreateEvent(client, payload)),
  update_event: (client, payload) => storeFile(client, () => handleUpdateEvent(client, payload)),
  set_event_status: handleSetStatus,
  delete_event: handleDeleteEvent,
  set_event_interest: handleSetInterest,
  get_event_members: handleGetMembers
};
