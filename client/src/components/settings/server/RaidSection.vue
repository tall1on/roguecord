<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSettingsPage } from '../../../composables/useSettingsPage'
import { useCommunityStore } from '../../../stores/community'
import type { AutomodSettings } from '../../../utils/automodRules'
import { COMMUNITY_LIMITS as LIMITS, type RaidSettings } from '../../../utils/communitySettings'
import { formatMoment, formatSpan } from '../../../utils/dateText'
import DialogField from '../../dialogs/DialogField.vue'
import SaveBar from '../SaveBar.vue'
import SettingsSwitch from '../user/SettingsSwitch.vue'
import AlertChannelField from './automod/AlertChannelField.vue'
import NumberField from './automod/NumberField.vue'

const community = useCommunityStore()
const page = useSettingsPage<AutomodSettings, Omit<RaidSettings, 'paused_until'>>({
  get: 'get_automod', save: 'save_raid_settings', answer: 'automod_settings',
  read: ({ raid: { paused_until: _, ...raid } }) => raid,
  write: (raid) => ({ raid })
})
const { loaded, form, dirty, saving, saved, error } = page

const PAUSES = [5, 10, 30, 60, 6 * 60, 24 * 60, 3 * 24 * 60, 7 * 24 * 60]
const pauses = computed(() => form.value && !PAUSES.includes(form.value.pause_minutes) ? [...PAUSES, form.value.pause_minutes].sort((a, b) => a - b) : PAUSES)
const pauseNow = ref(60)
const REACTIONS: { reaction: RaidSettings['reaction']; label: string; description: string }[] = [
  { reaction: 'alert', label: 'Only send an alert', description: 'Everybody can still join. It comes once per wave.' },
  { reaction: 'pause', label: 'Pause joining', description: 'Nobody new gets in for a while, not even with an invite.' }
]
// What is being edited stays as it is.
const setPause = (minutes: number | null) => page.run('pause_joining', { minutes }, true)
</script>

<template>
  <div v-if="!loaded || !form" class="text-sm text-zinc-400" role="status">{{ error || 'Loading…' }}</div>
  <div v-else class="max-w-3xl space-y-5 pb-6">
    <section class="rounded-xl border p-5 phone:p-4" :class="community.pausedUntil ? 'border-amber-400/30 bg-amber-400/10' : 'border-white/5 bg-zinc-900'" aria-label="Pause joining now">
      <template v-if="community.pausedUntil">
        <p class="text-sm font-medium text-amber-200">Nobody new can join until {{ formatMoment(community.pausedUntil) }}. Members and admins still get in.</p>
        <button type="button" class="mt-3 min-h-10 rounded-lg bg-indigo-600 px-5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50 touch:min-h-11" :disabled="saving" @click="setPause(null)">Allow joining again</button>
      </template>
      <template v-else>
        <h4 class="text-sm font-semibold text-white">Pause joining now</h4>
        <p class="mt-1 text-sm text-zinc-400">For when many unwanted people join. Members and admins still get in.</p>
        <div class="mt-3 flex flex-wrap items-center gap-3">
          <select v-model="pauseNow" aria-label="How long" class="min-h-10 rounded-lg border border-white/10 bg-zinc-950 px-3 text-sm font-medium text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50 touch:min-h-11">
            <option v-for="minutes in PAUSES" :key="minutes" :value="minutes">{{ formatSpan(minutes * 60) }}</option>
          </select>
          <button type="button" class="min-h-10 rounded-lg bg-rose-600 px-5 text-sm font-medium text-white hover:bg-rose-500 disabled:opacity-50 touch:min-h-11" :disabled="saving" @click="setPause(pauseNow)">Pause joining</button>
        </div>
      </template>
    </section>

    <section class="space-y-5 rounded-xl border border-white/5 bg-zinc-900 p-5 phone:p-4" aria-label="Automatic protection">
      <SettingsSwitch v-model="form.enabled" label="React when many people join at once" />
      <p class="flex flex-wrap items-center gap-2 text-sm text-zinc-300">
        More than
        <NumberField v-model="form.members" label="New members" :min="1" :max="LIMITS.raidMembers" />
        new members within
        <NumberField v-model="form.seconds" label="Seconds" :min="1" :max="LIMITS.raidSeconds" />
        seconds
      </p>
      <fieldset class="space-y-2">
        <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">What happens then</legend>
        <label v-for="option in REACTIONS" :key="option.reaction" class="flex cursor-pointer items-start gap-3 rounded-lg border p-3" :class="form.reaction === option.reaction ? 'border-indigo-500/50 bg-indigo-500/10' : 'border-white/5 bg-zinc-950/50 hover:border-white/10'">
          <input v-model="form.reaction" type="radio" name="raid-reaction" :value="option.reaction" class="mt-0.5 size-4 accent-indigo-500" />
          <span><span class="block text-sm font-medium text-white">{{ option.label }}</span><span class="mt-0.5 block text-xs text-zinc-400">{{ option.description }}</span></span>
        </label>
      </fieldset>
      <DialogField v-if="form.reaction === 'pause'" v-slot="{ id, fieldClass }" label="Pause for">
        <select :id="id" v-model="form.pause_minutes" :class="fieldClass" class="border-white/10! bg-zinc-950!">
          <option v-for="minutes in pauses" :key="minutes" :value="minutes">{{ formatSpan(minutes * 60) }}</option>
        </select>
      </DialogField>
      <AlertChannelField v-model="form.alert_channel_id" :public-channel-ids="loaded.public_channel_ids" :initial="loaded.raid.alert_channel_id" />
    </section>
    <SaveBar :dirty="dirty" :saving="saving" :saved="saved" :error="error" @save="page.save" @discard="page.discard" />
  </div>
</template>
