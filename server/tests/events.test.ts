import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { startServer, type TestServer } from './harness';

type Member = Awaited<ReturnType<TestServer['member']>>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let s: TestServer;
let everyone: string;
let admin: Member;
/** Does what a restart does. */
let startEvents: () => Promise<void>;
before(async () => {
  s = await startServer();
  everyone = (await s.models.getServerRoles(s.serverId)).find(({ key }) => key === 'all_users')!.id;
  ({ startEvents } = require('../src/ws/features/events') as typeof import('../src/ws/features/events'));
  admin = await s.member('Admin');
  await s.makeAdmin(admin.id);
});

const event = (more: object = {}) => ({ name: 'Game night', description: 'Bring *snacks*', location: 'Town hall', starts_at: Date.now() + DAY, time_zone: 'Europe/Berlin', ...more });
async function attempt(c: Member, type: string, payload: object): Promise<string | undefined> {
  c.clear();
  await c.send(type, payload);
  return c.last('error')?.message;
}
async function create(c: Member, more?: object): Promise<string> {
  assert.equal(await attempt(c, 'create_event', event(more)), undefined);
  return c.last('event_saved').event_id;
}
const planner = async (name: string) => {
  const member = await s.member(name);
  await s.grant(member.id, ['create_events']);
  return member;
};
const hiddenVoice = async () => {
  const channel = await s.channel('voice');
  await s.models.setPermissionOverride({ target_type: 'channel', target_id: channel.id, subject_type: 'role', subject_id: everyone, allow: [], deny: ['view_channel'] });
  return channel;
};
const stored = async (id: string) => (await s.models.getEvent(id))!;
const move = (id: string, data: object) => s.database.prisma.events.update({ where: { id }, data });
const notices = (c: Member, id: string) => c.messages.filter(({ type, payload }) => type === 'event_notice' && payload.event.id === id).map(({ payload }) => payload.kind);

test('an event reaches everybody, and its creator is interested', async () => {
  const [creator, other] = [await planner('Planner'), await s.member('Guest')];
  const starts_at = Date.now() + 2 * DAY;
  await creator.send('create_event', event({ name: '  Game \n night ', starts_at, ends_at: starts_at + HOUR, reminder_minutes: 15, recurrence: 'weekly', request_id: 'q' }));
  const { event_id: id, request_id } = creator.last('event_saved');
  assert.equal(request_id, 'q');
  const { event: shown } = other.last('event_updated');
  const { created_at, ...rest } = shown;
  assert.deepEqual(rest, {
    id, creator_id: creator.id, name: 'Game night', description: 'Bring *snacks*', channel_id: null, location: 'Town hall', first_starts_at: starts_at, starts_at,
    ends_at: starts_at + HOUR, time_zone: 'Europe/Berlin', recurrence: 'weekly', status: 'planned', reminder_minutes: 15, finished_at: null, image_url: null, interested: 1
  });
  assert.ok(created_at <= Date.now());
  assert.deepEqual(creator.last('event_interest_set'), { event_id: id, interested: true });
  await other.send('get_events', { request_id: 'list' });
  assert.deepEqual([other.last('events_list').request_id, other.last('events_list').interested_ids], ['list', []]);
  assert.deepEqual(other.last('events_list').events.find((entry: any) => entry.id === id), shown);
  await creator.send('get_events', {});
  assert.deepEqual(creator.last('events_list').interested_ids, [id]);
});

test('bad events are refused', async () => {
  const creator = await planner('Fuzzer');
  const text = await s.channel('text');
  const hidden = await hiddenVoice();
  const temporary = await s.channel('voice');
  await s.database.prisma.channels.update({ where: { id: temporary.id }, data: { temporary_owner_id: creator.id } });
  const { invalidateAccess } = require('../src/access') as typeof import('../src/access');
  invalidateAccess();
  const soon = Date.now() + HOUR;
  for (const more of [
    { name: '' }, { name: 5 }, { name: 'x'.repeat(101) }, { description: 'x'.repeat(1001) }, { description: {} }, { location: '' }, { location: 'x'.repeat(101) }, { location: 5 },
    { channel_id: 'nope' }, { channel_id: {} }, { channel_id: text.id }, { channel_id: hidden.id }, { channel_id: temporary.id },
    { starts_at: 'now' }, { starts_at: 1.5 }, { starts_at: null }, { starts_at: Date.now() - HOUR }, { starts_at: Date.now() + 800 * DAY }, { starts_at: 1e300 },
    { starts_at: soon, ends_at: soon }, { starts_at: soon, ends_at: soon - 1 }, { starts_at: soon, ends_at: soon + 15 * DAY }, { ends_at: 'x' },
    { starts_at: soon, ends_at: soon + DAY, recurrence: 'daily' }, { recurrence: 'yearly' }, { time_zone: 'Mars' }, { time_zone: undefined },
    { reminder_minutes: 0 }, { reminder_minutes: 1441 }, { reminder_minutes: '5' },
    { image: 5 }, { image: 'https://a.example/x.png' }, { image: 'data:image/svg+xml;base64,PHN2Zz4=' }, { image: 'data:image/png;base64,PHN2Zz4=' },
    { image: `data:image/png;base64,iVBORw0KGgo${'A'.repeat(3 * 1024 * 1024)}` }
  ]) assert.ok(await attempt(creator, 'create_event', event(more)), JSON.stringify(more).slice(0, 80));
  for (const type of ['create_event', 'update_event', 'set_event_status', 'delete_event', 'set_event_interest', 'get_event_members']) {
    for (const payload of [null, {}, { event_id: {} }]) {
      creator.clear();
      await creator.send(type, payload);
      assert.ok(creator.last('error'), type);
      assert.notEqual(creator.last('error').message, 'Internal server error');
    }
  }
  assert.equal(await s.models.countOpenEvents(creator.id), 0);
});

test('only those with the right create events, and not without end', async () => {
  const [member, creator] = [await s.member('Plain'), await planner('Busy')];
  assert.match(await attempt(member, 'create_event', event()) ?? '', /cannot create events/);
  for (let i = 0; i < 10; i++) await create(creator, { name: `Event ${i}` });
  assert.match(await attempt(creator, 'create_event', event()) ?? '', /can have 10/);
  await s.database.prisma.events.deleteMany({ where: { creator_id: creator.id } });
  assert.match(await attempt(creator, 'create_event', event()) ?? '', /many events/);
});

test('an event in a voice channel exists only for those who see the channel', async () => {
  const outsider = await s.member('Outsider');
  const [hidden, open] = [await hiddenVoice(), await s.channel('voice')];
  outsider.clear();
  const id = await create(admin, { channel_id: hidden.id, location: 'ignored' });
  assert.equal((await stored(id)).location, null);
  await outsider.send('get_events', {});
  assert.ok(!outsider.last('events_list').events.some((entry: any) => entry.id === id));
  for (const [type, more] of [['set_event_interest', { interested: true }], ['get_event_members', {}], ['update_event', event()], ['set_event_status', { action: 'cancel' }], ['delete_event', {}]] as const) {
    assert.equal(await attempt(outsider, type, { event_id: id, ...more }), 'Event not found', type);
  }
  assert.equal(await attempt(admin, 'update_event', { ...event({ channel_id: open.id }), event_id: id }), undefined);
  assert.equal(outsider.last('event_updated').event.id, id);
  await outsider.send('set_event_interest', { event_id: id, interested: true });
  outsider.clear();
  assert.equal(await attempt(admin, 'update_event', { ...event({ channel_id: hidden.id }), event_id: id }), undefined);
  assert.deepEqual(outsider.last('event_removed'), { event_id: id });
  assert.equal(outsider.last('event_updated'), undefined);
  await admin.send('set_event_status', { event_id: id, action: 'start' });
  await move(id, { starts_at: Date.now() - 1000 });
  await startEvents();
  assert.deepEqual([(await stored(id)).status, notices(admin, id), notices(outsider, id)], ['running', ['start'], []]);

  await s.models.deleteChannel(hidden.id);
  await startEvents();
  assert.equal(await s.models.getEvent(id), undefined);
  assert.equal(await s.database.prisma.event_interests.count({ where: { event_id: id } }), 0);
});

test('others change events only with the right, and only of lower members', async () => {
  const [creator, colleague, moderator] = [await planner('Own'), await planner('Colleague'), await s.member('Mod')];
  await s.grant(moderator.id, ['manage_events']);
  const [own, higher] = [await create(creator), await create(admin)];
  const change = (c: Member, event_id: string) => attempt(c, 'update_event', { ...event({ name: 'Changed' }), event_id });
  assert.match(await change(colleague, own) ?? '', /Insufficient/);
  assert.match(await change(moderator, higher) ?? '', /below your highest role/);
  assert.equal(await change(creator, own), undefined);
  assert.equal(await change(moderator, own), undefined);
  assert.equal(await attempt(moderator, 'set_event_status', { event_id: own, action: 'cancel' }), undefined);
  assert.deepEqual([notices(creator, own), notices(moderator, own)], [['cancelled'], []]);
  assert.match(await change(creator, own) ?? '', /is over/);
  assert.match(await attempt(creator, 'set_event_interest', { event_id: own, interested: true }) ?? '', /is over/);
  assert.match(await attempt(admin, 'delete_event', { event_id: higher }) ?? '', /Cancel/);
  assert.equal(await attempt(moderator, 'delete_event', { event_id: own }), undefined);
  assert.deepEqual(creator.last('event_removed'), { event_id: own });
  const entries = await s.database.prisma.audit_log.findMany({ where: { target_id: own }, orderBy: { id: 'asc' } });
  assert.deepEqual(entries.map(({ actor_id, action }) => [actor_id, action]), [
    [creator.id, 'event.create'], [moderator.id, 'event.update'], [moderator.id, 'event.cancel'], [moderator.id, 'event.delete']
  ]);
  await s.models.setUserServerRoles(s.serverId, creator.id, []);
  const lost = await create(moderator);
  await s.database.prisma.events.update({ where: { id: lost }, data: { creator_id: creator.id } });
  assert.match(await change(creator, lost) ?? '', /Insufficient/, 'also own events need the right');
});

test('people say that they are interested, and everybody sees who', async () => {
  const [creator, guest] = [await planner('Host'), await s.member('Fan')];
  const second = await s.member('Fan', undefined, guest.pair);
  const id = await create(creator);
  for (const interested of [undefined, 1, 'yes']) assert.ok(await attempt(guest, 'set_event_interest', { event_id: id, interested }));
  await guest.send('set_event_interest', { event_id: id, interested: true });
  await guest.send('set_event_interest', { event_id: id, interested: true });
  assert.deepEqual(second.last('event_interest_set'), { event_id: id, interested: true });
  await creator.send('get_event_members', { event_id: id, request_id: 'm' });
  const { members, ...rest } = creator.last('event_members');
  assert.deepEqual([rest, members.map(({ username }: any) => username)], [{ request_id: 'm', event_id: id, next: null }, ['Host', 'Fan']]);
  assert.equal((await stored(id)).interested, 2);
  await admin.send('timeout_member', { targetUserId: guest.id, duration_seconds: 600 });
  assert.match(await attempt(guest, 'set_event_interest', { event_id: id, interested: false }) ?? '', /timed out/);
});

test('an event reminds, starts and ends once, also after a restart', async () => {
  const [creator, guest, other] = [await planner('Clock'), await s.member('Waiting'), await s.member('Elsewhere')];
  const starts_at = Date.now() + 2 * HOUR;
  const id = await create(creator, { starts_at, ends_at: starts_at + HOUR, reminder_minutes: 60 });
  await guest.send('set_event_interest', { event_id: id, interested: true });
  await startEvents();
  assert.deepEqual(notices(guest, id), []);
  /** Lets the time of this event pass. */
  const pass = async (start: number) => {
    const { reminded_for } = await stored(id);
    await move(id, { starts_at: start, ends_at: start + HOUR, reminded_for: reminded_for === null ? null : start });
    await startEvents();
    await startEvents();
  };
  await pass(Date.now() + 30 * MINUTE);
  assert.deepEqual([notices(guest, id), (await stored(id)).status], [['reminder'], 'planned']);
  await pass(Date.now() - MINUTE);
  assert.deepEqual([notices(guest, id), notices(other, id), (await stored(id)).status], [['reminder', 'start'], [], 'running']);
  assert.match(await attempt(creator, 'update_event', { ...event({ starts_at: Date.now() + DAY }), event_id: id }) ?? '', /already started/);
  const { starts_at: started, ends_at } = await stored(id);
  assert.equal(await attempt(creator, 'update_event', { ...event({ name: 'Longer', starts_at: started, ends_at: ends_at! + HOUR }), event_id: id }), undefined);
  await pass(Date.now() - 2 * HOUR);
  assert.deepEqual([notices(guest, id), (await stored(id)).status], [['reminder', 'start'], 'over']);
});

test('what was missed completely is only over', async () => {
  const [creator, guest] = [await planner('Sleeper'), await s.member('Awake')];
  const [once, open, weekly] = [await create(creator), await create(creator), await create(creator, { recurrence: 'weekly' })];
  for (const id of [once, open, weekly]) await guest.send('set_event_interest', { event_id: id, interested: true });
  const past = Date.now() - 10 * DAY;
  await move(once, { starts_at: past, ends_at: past + HOUR });
  await move(open, { starts_at: Date.now() - HOUR });
  await move(weekly, { starts_at: past, first_starts_at: past, ends_at: past + HOUR });
  await startEvents();
  assert.deepEqual([(await stored(once)).status, (await stored(open)).status], ['over', 'running']);
  assert.deepEqual([notices(guest, once), notices(guest, open), notices(guest, weekly)], [[], ['start'], []]);
  const next = await stored(weekly);
  assert.equal(next.status, 'planned');
  assert.ok(next.starts_at > Date.now() && next.starts_at < Date.now() + 7 * DAY);
  assert.equal(next.ends_at! - next.starts_at, HOUR);
  assert.equal(next.first_starts_at, past);
  await move(open, { starts_at: Date.now() - 13 * HOUR });
  await startEvents();
  assert.equal((await stored(open)).status, 'over', 'without an end it is over after half a day');
});

test('a repeating event starts again if one of its times is running after a restart', async () => {
  const creator = await planner('Daily');
  const id = await create(creator, { recurrence: 'daily', time_zone: 'UTC' });
  const first = Date.now() - 5 * DAY - 10 * MINUTE;
  await move(id, { starts_at: first, first_starts_at: first, ends_at: first + HOUR });
  await startEvents();
  const next = await stored(id);
  assert.ok(next.starts_at <= Date.now() && next.ends_at! > Date.now());
  await startEvents();
  assert.deepEqual([(await stored(id)).status, notices(creator, id)], ['running', ['start']]);
  // Ended by hand, it goes on tomorrow.
  assert.equal(await attempt(creator, 'set_event_status', { event_id: id, action: 'end' }), undefined);
  const tomorrow = await stored(id);
  assert.deepEqual([tomorrow.status, tomorrow.starts_at], ['planned', next.starts_at + DAY]);
  assert.equal(await attempt(creator, 'set_event_status', { event_id: id, action: 'skip' }), undefined);
  assert.equal((await stored(id)).starts_at, next.starts_at + 2 * DAY);
  // Only another time starts the repetition again.
  const { starts_at, ends_at } = await stored(id);
  const same = { event_id: id, recurrence: 'daily', starts_at, ends_at };
  await creator.send('update_event', { ...event({ ...same, time_zone: 'UTC' }), name: 'Renamed' });
  assert.equal((await stored(id)).first_starts_at, first);
  await creator.send('update_event', event({ ...same, time_zone: 'Asia/Tokyo' }));
  assert.deepEqual([(await stored(id)).name, (await stored(id)).first_starts_at], ['Game night', starts_at]);
});

test('starting by hand works shortly before, and states cannot be mixed up', async () => {
  const creator = await planner('Early');
  const [far, near] = [await create(creator, { starts_at: Date.now() + 3 * DAY }), await create(creator, { starts_at: Date.now() + HOUR })];
  const act = (event_id: string, action: unknown) => attempt(creator, 'set_event_status', { event_id, action });
  assert.match(await act(far, 'start') ?? '', /12 hours/);
  for (const action of ['end', 'skip', 'pause', 5, undefined]) assert.ok(await act(near, action), String(action));
  assert.deepEqual((await Promise.all([1, 2, 3].map(() => creator.send('set_event_status', { event_id: near, action: 'start' })))).length, 3);
  assert.equal(creator.messages.filter(({ type }) => type === 'event_saved').length, 1);
  assert.equal(await act(near, 'end'), undefined);
  assert.equal((await stored(near)).status, 'over');
});

test('pictures are stored, replaced and removed with their event', async () => {
  const creator = await planner('Painter');
  const folder = join(s.directory, 'files', 'event-images');
  const files = () => existsSync(folder) ? readdirSync(folder) : [];
  const before = files().length;
  const id = await create(creator, { image: PNG });
  const url = creator.last('event_updated').event.image_url;
  assert.match(url, /^\/files\/event-images\/[\w-]+\.png\?e=\d+&s=/);
  const { starts_at } = await stored(id);
  const change = (more: object) => attempt(creator, 'update_event', { ...event({ starts_at, ...more }), event_id: id });
  assert.equal(await change({}), undefined);
  assert.equal(creator.last('event_updated').event.image_url, url);
  assert.equal(await change({ image: PNG }), undefined);
  assert.notEqual(creator.last('event_updated').event.image_url, url);
  assert.equal(files().length, before + 1);
  assert.equal(await change({ image: null }), undefined);
  assert.deepEqual([creator.last('event_updated').event.image_url, files().length], [null, before]);
  await change({ image: PNG });
  await creator.send('set_event_status', { event_id: id, action: 'cancel' });
  await creator.send('delete_event', { event_id: id });
  assert.equal(files().length, before);
});

test('old events are forgotten', async () => {
  const creator = await planner('Historian');
  const id = await create(creator);
  await creator.send('set_event_status', { event_id: id, action: 'cancel' });
  await startEvents();
  assert.ok(await stored(id));
  await move(id, { finished_at: Date.now() - 31 * DAY });
  await startEvents();
  assert.equal(await s.models.getEvent(id), undefined);
});
