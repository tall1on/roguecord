import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { ref } from 'vue'

let server, audit, dates, useRoles, useMembers
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom' })
  audit = await server.ssrLoadModule('/src/utils/auditText.ts')
  dates = await server.ssrLoadModule('/src/utils/dateText.ts')
  ;({ useRoles } = await server.ssrLoadModule('/src/stores/chat/roles.ts'))
  ;({ useMembers } = await server.ssrLoadModule('/src/stores/chat/members.ts'))
})
after(async () => server?.close())

const entry = (action, rest = {}) => ({ action, target_type: null, target_id: null, target_name: null, details: {}, ...rest })
const lookup = (id) => ({ r1: 'Helper', c1: '#general' })[id] ?? null

test('audit entries read as sentences, also unknown ones', () => {
  const { describeAuditAction: say } = audit
  assert.equal(say(entry('member.ban', { target_type: 'member', target_name: 'Bob' })), 'banned Bob')
  assert.equal(say(entry('member.ban')), 'banned a former member')
  assert.equal(say(entry('member.kick', { target_name: '$& {target}' })), 'kicked $& {target}')
  assert.equal(say(entry('channel.create', { target_type: 'channel', target_name: 'news' })), 'created the channel #news')
  assert.equal(say(entry('channel.permissions', { target_type: 'channel', target_id: 'c1' }), lookup), 'changed the permissions of #general')
  assert.equal(say(entry('message.delete')), 'deleted a message of a member')
  assert.equal(say(entry('soundboard.playLoud', { target_name: 'horn' })), 'did “soundboard play loud” on horn')
  for (const odd of ['', '.', 'constructor.toString', '__proto__', 'channel.', 'channel.constructor']) assert.equal(typeof say(entry(odd)), 'string')
  assert.equal(audit.labelAuditAction('key.create'), 'Privilege key: create')
  assert.equal(audit.labelAuditAction('channel'), 'Channel')
})

test('audit details name what changed and leave out what says nothing', () => {
  const show = (details) => audit.describeAuditDetails(details, lookup)
  assert.deepEqual(show({ title: { from: 'A', to: 'B' }, role_ids: ['r1', 'x'], channelId: 'c1', reason: null, ip: false, icon: true, empty: [], count: 3 }),
    ['Title: A → B', 'Role: Helper, x', 'Channel: #general', 'Icon', 'Count: 3'])
  assert.deepEqual(show({ nickname: { from: null, to: 'Bob' } }), ['Nickname: none → Bob'])
  assert.deepEqual(show({ until: 1_900_000_000_000 }), [`Until: ${dates.formatMoment(1_900_000_000_000)}`])
  assert.deepEqual(show({ nested: { a: 1, b: { c: null } } }), ['Nested: a 1, b c none'])
})

test('lengths and moments are short', () => {
  assert.deepEqual([60, 600, 3600, 86400, 604800, 2419200, 90].map(dates.formatSpan), ['1 minute', '10 minutes', '1 hour', '1 day', '1 week', '4 weeks', '90 seconds'])
  const now = new Date(2026, 5, 10, 12).getTime()
  assert.ok(!dates.formatMoment(now + 60_000, now).includes(','))
  assert.ok(dates.formatMoment(now + 86_400_000, now).includes(','))
  assert.ok(dates.formatMoment(new Date(2027, 0, 1).getTime(), now).includes('2027'))
  for (const span of dates.TIMEOUT_SPANS) assert.ok(span >= 60 && span <= 28 * 86400)
})

test('the own timeout takes the rights but not the rank, and only from oneself', () => {
  const me = { id: 'me', username: 'Me', role: 'user', role_ids: ['r'], created_at: '' }
  const roles = useRoles({ server: ref(null), currentUser: ref(me) })
  const role = (id, key, position, permissions) => ({ id, serverId: 's', key, name: id, color: null, permissions, isDefault: false, isDeletable: true, position })
  roles.setPermissionsVersion(2)
  roles.handlers.server_roles_list({ roles: [role('r', 'custom', 5, ['kick_members']), role('low', 'custom2', 1, ['send_messages']), role('all', 'all_users', 0, ['send_messages'])] })
  const other = { ...me, id: 'other', role_ids: ['low'] }
  assert.ok(roles.canManageTargetUser(other, 'kick_members'))
  roles.handlers.moderation_state({ own_timeout: { until: 1, reason: null } })
  assert.ok(!roles.currentUserHasPermission('kick_members') && !roles.currentUserHasPermission('send_messages'))
  assert.ok(roles.currentUserHasPermission('view_channel'))
  assert.equal(roles.getUserHighestRolePosition(me), 5)
  assert.ok(roles.userHasPermission(other, 'send_messages'))
  roles.handlers.moderation_state({ own_timeout: null })
  assert.ok(roles.canManageTargetUser(other, 'kick_members'))
})

test('a new nickname replaces the list of members, so that calls notice it', () => {
  const members = useMembers({ currentUser: ref(null), currentUserRole: ref(''), send: () => true, normalizeUser: (user) => user, normalizeUsers: (list) => list,
    saveLocalStatusEmoji() {}, saveLocalStatusText() {}, onMemberList() {} })
  members.handlers.member_list({ members: [{ id: 'a', username: 'A' }], onlineUserIds: [] }, true)
  const previous = members.users.value
  members.handlers.user_updated({ user: { id: 'a', username: 'Nick', account_name: 'A' } }, true)
  assert.notEqual(members.users.value, previous)
  assert.equal(members.users.value[0].username, 'Nick')
})
