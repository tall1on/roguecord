<script setup lang="ts">
import { computed, ref } from 'vue'
import { Plus } from 'lucide-vue-next'
import { useSettingsPage } from '../../../composables/useSettingsPage'
import { useChatStore } from '../../../stores/chat'
import { errorText } from '../../../utils/accessTypes'
import { COMMUNITY_LIMITS as LIMITS, type RulesSettings } from '../../../utils/communitySettings'
import { moveEntry } from '../../../utils/moveEntry'
import SaveBar from '../SaveBar.vue'
import SettingsSwitch from '../user/SettingsSwitch.vue'
import ListMoveButtons from './ListMoveButtons.vue'

const chat = useChatStore()
const page = useSettingsPage<RulesSettings, { enabled: boolean; rules: string[] }>({
  get: 'get_rules_settings', save: 'save_rules_settings', answer: 'rules_settings',
  read: ({ enabled, rules }) => ({ enabled, rules })
})
const { loaded, form, dirty, saving, saved, error } = page

const asking = ref(false)
const asked = ref('')
const canAsk = computed(() => loaded.value?.enabled && !dirty.value && !asking.value)
const askAgain = async () => {
  if (!canAsk.value || !window.confirm('Ask everybody to accept the rules again? Until they do, they can only read, and calls end for them. You and other admins are left out.')) return
  asking.value = true
  try {
    await chat.request('ask_rules_again', {}, ({ type }) => type === 'rules_asked_again' ? true : null)
    asked.value = 'Everybody is asked now.'
  } catch (reason) {
    asked.value = errorText(reason)
  } finally {
    asking.value = false
  }
}
</script>

<template>
  <div v-if="!form" class="text-sm text-zinc-400" role="status">{{ error || 'Loading…' }}</div>
  <div v-else class="max-w-3xl space-y-5 pb-6">
    <section class="space-y-5 rounded-xl border border-white/5 bg-zinc-900 p-5 phone:p-4">
      <SettingsSwitch v-model="form.enabled" label="New members have to accept the rules" description="Until then they can only read, whatever roles they have. Admins and whoever is already a member are not asked." />
      <div>
        <h4 class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Rules</h4>
        <ol class="space-y-2">
          <li v-for="(_, index) in form.rules" :key="index" class="flex items-start gap-2 phone:flex-wrap phone:justify-end">
            <span class="w-5 shrink-0 pt-2.5 text-right text-sm font-semibold text-zinc-500 phone:hidden" aria-hidden="true">{{ index + 1 }}</span>
            <textarea v-model="form.rules[index]" rows="2" :maxlength="LIMITS.ruleLength" :aria-label="`Rule ${index + 1}`" class="min-w-0 flex-1 resize-y rounded-lg border border-white/10 bg-zinc-950 p-2.5 text-sm text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50 phone:basis-full" />
            <ListMoveButtons :name="`rule ${index + 1}`" :first="index === 0" :last="index === form.rules.length - 1" @move="moveEntry(form.rules, index, $event)" @remove="form.rules.splice(index, 1)" />
          </li>
        </ol>
        <button v-if="form.rules.length < LIMITS.rules" type="button" class="mt-2 flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium text-indigo-300 hover:bg-zinc-800 hover:text-indigo-200 touch:min-h-11" @click="form.rules.push('')"><Plus class="h-4 w-4" />Add rule</button>
      </div>
    </section>
    <SaveBar :dirty="dirty" :saving="saving" :saved="saved" :error="error" @save="page.save" @discard="page.discard" />
    <section v-if="loaded?.enabled" class="rounded-xl border border-white/5 bg-zinc-900 p-5 phone:p-4">
      <h4 class="text-sm font-semibold text-white">Ask everybody again</h4>
      <p class="mt-1 text-sm text-zinc-400">After you changed the rules, members from before only have to accept the new ones if you ask them.</p>
      <div class="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" class="min-h-10 rounded-lg bg-zinc-800 px-4 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 touch:min-h-11" :disabled="!canAsk" @click="askAgain">Ask everybody</button>
        <p class="text-sm text-zinc-300" role="status">{{ asked }}</p>
      </div>
    </section>
  </div>
</template>
