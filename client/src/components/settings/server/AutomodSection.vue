<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Link2, MessageSquareWarning, Plus, Trash2, Type } from 'lucide-vue-next'
import { useSettingsPage } from '../../../composables/useSettingsPage'
import {
  AUTOMOD_LIMITS, type AutomodKind, type AutomodRule, type AutomodSettings, DEFAULT_CONFIGS, describeActions, describeRule
} from '../../../utils/automodRules'
import SaveBar from '../SaveBar.vue'
import SplitPane from '../SplitPane.vue'
import AutomodTest from './automod/AutomodTest.vue'
import RuleEditor from './automod/RuleEditor.vue'

const KINDS: { kind: AutomodKind; icon: typeof Type; add: string }[] = [
  { kind: 'words', icon: Type, add: 'Words and phrases' }, { kind: 'spam', icon: MessageSquareWarning, add: 'Spam' }, { kind: 'links', icon: Link2, add: 'Links' }
]

/** Null shows the overview. An id that is not saved yet belongs to a new rule. */
const openId = ref<string | null>(null)
const newRule = ref<AutomodRule | null>(null)
const page = useSettingsPage<AutomodSettings, AutomodRule | null>({
  get: 'get_automod', save: 'save_automod_rule', answer: 'automod_settings',
  read: (settings) => {
    if (settings.saved_id) {
      openId.value = settings.saved_id
      newRule.value = null
      // Only news once.
      delete settings.saved_id
    }
    return newRule.value ?? settings.rules.find(({ id }) => id === openId.value) ?? null
  },
  write: (rule) => ({ rule: newRule.value ? { ...rule, id: undefined } : rule })
})
const { loaded, form, revision, saving, saved, error } = page
const rules = computed(() => loaded.value?.rules ?? [])
// A new rule can be saved as it is.
const dirty = computed(() => form.value !== null && (page.dirty.value || newRule.value !== null))
const initialAlertChannel = computed(() => rules.value.find(({ id }) => id === openId.value)?.alert_channel_id ?? null)

const root = ref<HTMLElement | null>(null)
watch(openId, () => root.value?.scrollIntoView({ block: 'start' }), { flush: 'post' })

const mayLeave = () => !page.dirty.value || window.confirm('Leave this rule without saving it?')
const open = (id: string | null) => {
  if (id === openId.value || saving.value || !mayLeave()) return
  newRule.value = null
  openId.value = id
  page.discard()
}
const add = (kind: AutomodKind) => {
  if (saving.value || !mayLeave()) return
  newRule.value = {
    id: `new-${kind}-${Date.now()}`, name: KINDS.find((entry) => entry.kind === kind)!.add, enabled: true, exempt_role_ids: [], exempt_channel_ids: [],
    block: true, alert_channel_id: null, timeout_seconds: null, message: null, kind, config: DEFAULT_CONFIGS[kind]
  } as AutomodRule
  openId.value = newRule.value.id
  page.discard()
}
const discard = () => {
  if (newRule.value) { newRule.value = null; openId.value = null }
  page.discard()
}
const remove = async () => {
  const rule = form.value
  if (!rule || saving.value) return
  if (newRule.value) return discard()
  if (!window.confirm(`Delete the rule ${rule.name}?`)) return
  if (await page.run('delete_automod_rule', { id: rule.id })) openId.value = null
}
</script>

<template>
  <div v-if="!loaded" class="text-sm text-zinc-400" role="status">{{ error || 'Loading…' }}</div>
  <div v-else ref="root" class="max-w-5xl scroll-mt-2 pb-6">
    <SplitPane :open="form !== null" back-label="All rules" @back="open(null)">
      <template #list>
        <div class="space-y-1">
          <button type="button" class="min-h-10 w-full rounded-lg px-3 text-left text-sm font-medium transition-colors touch:min-h-11 phone:hidden" :class="openId === null ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'" @click="open(null)">Overview</button>
          <button v-for="rule in rules" :key="rule.id" type="button" class="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors touch:min-h-11" :class="openId === rule.id ? 'bg-zinc-800 text-white' : 'text-zinc-300 hover:bg-zinc-800/50'" @click="open(rule.id)">
            <component :is="KINDS.find(({ kind }) => kind === rule.kind)!.icon" class="h-4 w-4 shrink-0 text-zinc-500" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium">{{ rule.name }}</span>
              <span class="block truncate text-xs text-zinc-500">{{ rule.enabled ? describeRule(rule) : 'Off' }}</span>
            </span>
          </button>
        </div>
        <template v-if="rules.length < AUTOMOD_LIMITS.rules">
          <p class="mb-1 mt-4 px-3 text-[11px] font-bold uppercase tracking-wider text-zinc-500">New rule</p>
          <button v-for="{ kind, add: label } in KINDS" :key="kind" type="button" class="flex min-h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-medium text-indigo-300 hover:bg-zinc-800/50 hover:text-indigo-200 touch:min-h-11" @click="add(kind)"><Plus class="h-4 w-4 shrink-0" />{{ label }}</button>
        </template>
        <div class="mt-6 hidden phone:block"><AutomodTest hint="With all rules that are turned on." /></div>
      </template>

      <template v-if="form">
        <RuleEditor :key="revision" v-model="form" :settings="loaded" :initial-alert-channel="initialAlertChannel" />
        <SaveBar :dirty="dirty" :saving="saving" :saved="saved" :error="error" @save="page.save" @discard="discard" />
        <button type="button" class="mt-4 flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium text-rose-300 hover:bg-rose-500/10 touch:min-h-11" @click="remove"><Trash2 class="h-4 w-4" />Delete this rule</button>
      </template>
      <div v-else class="space-y-5 rounded-xl border border-white/5 bg-zinc-900 p-5">
        <p class="text-sm text-zinc-300">AutoMod reads messages before anybody else does, and also when they are edited. {{ rules.length ? 'Choose a rule on the left to change it.' : 'There are no rules yet. Add one on the left.' }}</p>
        <p class="text-sm text-zinc-400">Admins, and members who may manage messages in a channel, are never checked. Private messages are encrypted and never checked either.</p>
        <ul v-if="rules.some(({ enabled }) => enabled)" class="space-y-1 text-sm text-zinc-400">
          <li v-for="rule in rules.filter(({ enabled }) => enabled)" :key="rule.id" class="break-words"><span class="font-medium text-zinc-200">{{ rule.name }}</span> {{ describeActions({ ...rule, alert: rule.alert_channel_id !== null }) }}.</li>
        </ul>
        <AutomodTest hint="With all rules that are turned on. How fast somebody writes cannot be tested here." />
        <p v-if="error" class="text-sm text-rose-300" role="alert">{{ error }}</p>
      </div>
    </SplitPane>
  </div>
</template>
