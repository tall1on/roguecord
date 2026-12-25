import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let view, slowmode, roles

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  view = await server.ssrLoadModule('/src/utils/permissionView.ts')
  slowmode = await server.ssrLoadModule('/src/utils/slowmode.ts')
  roles = await server.ssrLoadModule('/src/utils/roleForm.ts')
})

after(async () => server?.close())

const role = (id, permissions, extra = {}) => ({ id, key: id, name: id, color: null, permissions, position: 1, isDefault: false, isDeletable: true, ...extra })
const everyone = role('everyone', ['view_channel', 'send_messages'], { key: 'all_users', position: 0 })
const mods = role('mods', ['manage_messages'], { position: 5 })
const rule = (target_type, target_id, subject_type, subject_id, allow, deny) => ({ target_type, target_id, subject_type, subject_id, allow, deny })
const names = { role: (id) => id.toUpperCase(), category: 'Area', channel: 'talk' }

test('what is inherited leaves out the own rule, and says where it comes from', () => {
  const target = { type: 'channel', id: 'c', categoryId: 'a' }
  const overrides = [
    rule('category', 'a', 'role', 'everyone', [], ['send_messages']),
    rule('channel', 'c', 'role', 'mods', ['send_messages'], []),
    rule('channel', 'other', 'role', 'mods', ['attach_files'], [])
  ]
  const explain = (subject, list = [everyone, mods]) => view.explainInherited({ subject, target, roles: list, overrides })
  const forMods = explain({ type: 'role', id: 'mods' })
  assert.equal(forMods.get('send_messages').granted, false)
  assert.equal(view.describeReason(forMods.get('send_messages'), names), 'Denied for the role EVERYONE in the category Area')
  assert.equal(view.describeReason(forMods.get('manage_messages'), names), 'Allowed by the role MODS')
  assert.equal(view.describeReason(forMods.get('attach_files'), names), 'No role allows it')
  assert.equal(explain({ type: 'role', id: 'everyone' }).get('manage_messages').granted, false, 'other roles do not count for a role')

  const member = explain({ type: 'member', id: 'u' })
  assert.equal(view.describeReason(member.get('send_messages'), names), 'Allowed for the role MODS in the channel talk')
  // For a category, only its own level counts.
  const category = view.explainInherited({ subject: { type: 'role', id: 'everyone' }, target: { type: 'category', id: 'a', categoryId: null }, roles: [everyone], overrides })
  assert.equal(category.get('send_messages').granted, true)
})

test('other reasons read well', () => {
  assert.equal(view.describeReason({ granted: true, by: 'admin' }, names), 'Admins can do everything')
  assert.match(view.describeReason({ granted: false, by: 'hidden' }, names), /hidden/)
  assert.equal(view.describeReason({ granted: true, by: 'roles', roleIds: ['a', 'b', 'c'] }, names), 'Allowed by the roles A, B and C')
  assert.equal(view.describeReason({ granted: false, by: 'override', target_type: 'channel', subject_type: 'member', subjectIds: ['u'] }, names), 'Denied for this member in the channel talk')
})

test('rules have three states', () => {
  let rules = view.withRule(view.NO_RULES, 'send_messages', 'allow')
  rules = view.withRule(rules, 'view_channel', 'deny')
  assert.deepEqual(rules, { allow: ['send_messages'], deny: ['view_channel'] })
  rules = view.withRule(rules, 'send_messages', 'deny')
  assert.equal(view.ruleState(rules, 'send_messages'), 'deny')
  assert.deepEqual(rules.allow, [])
  assert.ok(view.sameRules(view.withRule(view.withRule(rules, 'send_messages', 'inherit'), 'view_channel', 'inherit'), view.NO_RULES))
  assert.ok(!view.sameRules(rules, view.NO_RULES))
})

test('channels offer the rights that mean something there', () => {
  assert.ok(view.relevantPermissions('text').includes('send_messages') && !view.relevantPermissions('text').includes('send_rss_messages'))
  assert.ok(view.relevantPermissions('voice').length > 2 && !view.relevantPermissions('voice').includes('send_messages'))
  const all = new Set(['text', 'rss', 'folder', 'voice', 'drive'].flatMap(view.relevantPermissions))
  assert.deepEqual(view.relevantPermissions().filter((key) => !all.has(key)), [], 'every channel right belongs somewhere')
  assert.deepEqual(view.groupPermissions('BAN').flatMap((group) => group.permissions.map(({ key }) => key)).includes('ban_members'), true)
  assert.deepEqual(view.groupPermissions('no such right'), [])
})

test('slowmode is readable', () => {
  assert.deepEqual([0, 5, 60, 90, 3600, 21600].map(slowmode.formatSlowmode), ['Off', '5 seconds', '1 minute', '1 minute 30 seconds', '1 hour', '6 hours'])
  assert.deepEqual([5, 65, 3723].map(slowmode.formatCountdown), ['0:05', '1:05', '1:02:03'])
  assert.ok(slowmode.slowmodeOptions(42).includes(42))
  assert.deepEqual(slowmode.slowmodeOptions(5), slowmode.SLOWMODE_STEPS)
})

test('unsaved changes to roles survive news from the server', () => {
  const before = [everyone, role('a', ['kick_members'], { position: 1 }), role('b', [], { position: 2 })]
  const forms = roles.toRoleForms(before)
  assert.equal(roles.hasRoleChanges(forms, before), false)
  Object.assign(forms[1], { name: 'Edited', permissions: ['ban_members'] })
  forms[1].position = 2
  forms[2].position = 1
  assert.equal(roles.hasRoleChanges(forms, before), true)

  // Somebody else renames b, gives a another right and creates c.
  const next = [everyone, { ...before[1], permissions: ['kick_members', 'mute_members'] }, { ...before[2], name: 'Renamed' }, role('c', [], { position: 3 })]
  const merged = roles.mergeRoles(forms, before, next)
  const get = (list, id) => list.find((entry) => entry.id === id)
  assert.deepEqual([get(merged, 'a').name, get(merged, 'a').permissions, get(merged, 'a').position], ['Edited', ['mute_members', 'ban_members'], 2])
  assert.deepEqual([get(merged, 'b').name, get(merged, 'b').position], ['Renamed', 1])
  assert.ok(get(merged, 'c'))
  assert.deepEqual(merged.map(({ id }) => id), ['everyone', 'b', 'a', 'c'])

  // Once saved, nothing is left to save. Another order on the server wins.
  const saved = next.map((entry) => ({ ...entry, name: get(merged, entry.id).name, permissions: get(merged, entry.id).permissions, position: get(merged, entry.id).position }))
  assert.equal(roles.hasRoleChanges(roles.mergeRoles(merged, next, saved), saved), false)
  assert.equal(roles.mergeRoles(merged, next, next.filter(({ id }) => id !== 'a')).some(({ id }) => id === 'a'), false)
})
