import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { loadModules } from './loadModule.mjs'

let rules, lists, words, moving, audit, useRoles, useJoining, useCommunityStore
before(async () => {
  [rules, lists, words, moving, audit, { useRoles }, { useJoining }, { useCommunityStore }] = await loadModules(
    '/src/utils/automodRules.ts', '/src/utils/wordLists.ts', '/../server/src/automod/words.ts', '/src/utils/moveEntry.ts', '/src/utils/auditText.ts',
    '/src/stores/chat/roles.ts', '/src/stores/chat/joining.ts', '/src/stores/community.ts')
})

test('a refused message comes back without losing what was written since', () => {
  const { putBack } = rules
  assert.deepEqual(putBack('', '', 'one'), { text: 'one', kept: 'one' })
  assert.deepEqual(putBack('new', '', 'one'), { text: 'one\nnew', kept: 'one' })
  const first = putBack('', '', 'one')
  const second = putBack(`${first.text}\nnew`, first.kept, 'two')
  assert.equal(second.text, 'one\ntwo\nnew')
  // The field was emptied or changed in between.
  assert.equal(putBack('', 'one', 'two').text, 'two')
  assert.equal(putBack('on', 'one', 'two').text, 'two\non')
})

test('rules are described in few words', () => {
  assert.deepEqual(rules.readLines(' a  b \n\na b\nc'), ['a b', 'c'])
  const spam = { flood: { count: 1, seconds: 1 }, repeats: null, mentions: 3, emoji: null, lines: null, capitals: null }
  assert.equal(rules.describeRule({ kind: 'spam', config: spam }), 'Many messages, mentions')
  assert.equal(rules.describeRule({ kind: 'words', config: { words: ['a'], allowed: [] } }), '1 word')
  assert.equal(rules.describeActions({ block: true, alert: false, timeout_seconds: 600 }), 'blocks, times out for 10 minutes')
})

test('every word of the ready-made lists is valid', () => {
  for (const list of Object.values(lists.WORD_LISTS)) {
    assert.equal(new Set(list).size, list.length)
    for (const word of list) assert.equal(typeof words.readPattern(word), 'object', word)
  }
})

test('entries move only within their list', () => {
  const list = ['a', 'b', 'c']
  moving.moveEntry(list, 0, 1)
  assert.deepEqual(list, ['b', 'a', 'c'])
  moving.moveEntry(list, 0, -1)
  moving.moveEntry(list, 2, 1)
  assert.deepEqual(list, ['b', 'a', 'c'])
})

test('without the rules accepted, the app offers nothing, also after switching servers', () => {
  const me = { id: 'me', username: 'Me', role: 'user', role_ids: [], created_at: '' }
  const everyone = { id: 'all', serverId: 's', key: 'all_users', name: 'all', color: null, permissions: ['send_messages', 'view_channel'], isDefault: true, isDeletable: false, position: 0 }
  const make = () => useRoles({ server: ref(null), currentUser: ref(me) })
  const roles = make()
  roles.setPermissionsVersion(2)
  roles.handlers.server_roles_list({ roles: [everyone] })
  assert.ok(roles.currentUserHasPermission('send_messages'))
  roles.handlers.moderation_state({ own_timeout: null, must_accept_rules: true })
  assert.ok(!roles.currentUserHasPermission('send_messages') && roles.currentUserHasPermission('view_channel'))
  const other = make()
  other.importState(roles.exportState())
  assert.ok(!other.currentUserHasPermission('send_messages'))
  roles.handlers.moderation_state({ own_timeout: null })
  assert.ok(roles.currentUserHasPermission('send_messages'))
})

test('an invite can be used again after joining was paused', () => {
  let signIns = 0
  const joining = useJoining({ isConnecting: ref(true), isAuthPending: ref(true), getAddress: () => 'ws://x', signIn: () => { signIns++ }, disconnect: () => {} })
  joining.setJoinCredentials('ws://x', { code: 'ABC' })
  joining.handlers['auth:join_required']({ mode: 'open', reason: 'paused', message: 'Later' })
  assert.equal(joining.joinRequest.value.reason, 'paused')
  joining.joinAgain()
  assert.deepEqual([signIns, joining.getJoinCredentials()], [1, { code: 'ABC' }])
  joining.handlers['auth:join_required']({ mode: 'invite', reason: 'invalid', message: 'No' })
  assert.deepEqual(joining.getJoinCredentials(), {})
})

test('one step after the other, and a pause that ends', () => {
  setActivePinia(createPinia())
  const community = useCommunityStore()
  assert.equal(community.nextStep, null)
  const questions = { pending: true, questions: [], answers: [] }
  community.apply({ rules: { version: 1, rules: ['a'] }, questions, welcome: { description: 'x', channels: [] } })
  assert.equal(community.nextStep, 'rules')
  community.isPostponed = true
  community.apply({ rules: { version: 1, rules: ['a'] }, questions, welcome: null, joining_paused_until: Date.now() + 60_000 })
  assert.deepEqual([community.isPostponed, community.pausedUntil !== null], [true, true])
  community.apply({ rules: { version: 2, rules: ['b'] }, questions, welcome: null, joining_paused_until: Date.now() - 1 })
  assert.deepEqual([community.isPostponed, community.pausedUntil], [false, null])
  community.apply({ rules: null, questions, welcome: null })
  assert.equal(community.nextStep, 'questions')
  community.reset()
  assert.deepEqual([community.supported, community.nextStep], [false, null])
})

test('the audit log has sentences for all of this', () => {
  const say = (action, target_name = null) => audit.describeAuditAction({ action, target_type: 'server', target_id: null, target_name, details: {} })
  assert.equal(say('automod.update', 'Links'), 'changed the AutoMod rule Links')
  for (const action of ['raid.update', 'raid.alert', 'raid.pause', 'raid.resume', 'community.rules', 'community.ask_again', 'community.questions', 'community.welcome']) assert.ok(!say(action).startsWith('did '), action)
})
