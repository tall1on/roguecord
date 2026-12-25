<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore } from '../../../../stores/chat'
import { AUTOMOD_LIMITS as LIMITS, type AutomodRule, type AutomodSettings } from '../../../../utils/automodRules'
import { formatSpan, TIMEOUT_SPANS } from '../../../../utils/dateText'
import { isAdminRoleKey, isAllUsersRoleKey } from '../../../../utils/serverPermissions'
import ChipSelect from '../../../common/ChipSelect.vue'
import DialogField from '../../../dialogs/DialogField.vue'
import SettingsSwitch from '../../user/SettingsSwitch.vue'
import AlertChannelField from './AlertChannelField.vue'
import AutomodTest from './AutomodTest.vue'
import LinksFields from './LinksFields.vue'
import SpamFields from './SpamFields.vue'
import WordsFields from './WordsFields.vue'

defineProps<{ settings: AutomodSettings; initialAlertChannel: string | null }>()
const rule = defineModel<AutomodRule>({ required: true })

const chat = useChatStore()
const roles = computed(() => chat.serverRoles.filter(({ key }) => !isAllUsersRoleKey(key) && !isAdminRoleKey(key)).map(({ id, name, color }) => ({ id, label: name, color })))
const channels = computed(() => chat.activeServerChannels.filter(({ type }) => type === 'text' || type === 'rss').map(({ id, name }) => ({ id, label: `#${name}` })))
const spans = computed(() => {
  const own = rule.value.timeout_seconds
  return own === null || TIMEOUT_SPANS.includes(own) ? TIMEOUT_SPANS : [...TIMEOUT_SPANS, own].sort((a, b) => a - b)
})
const does = computed(() => rule.value.block || rule.value.alert_channel_id !== null || rule.value.timeout_seconds !== null)
const cardClass = 'space-y-5 rounded-xl border border-white/5 bg-zinc-900 p-5 phone:p-4'
</script>

<template>
  <div class="space-y-4">
    <div :class="cardClass">
      <SettingsSwitch v-model="rule.enabled" label="Turned on" />
      <DialogField v-slot="{ id, fieldClass }" label="Name">
        <input :id="id" v-model="rule.name" type="text" :maxlength="LIMITS.name" :class="fieldClass" class="border-white/10! bg-zinc-950!" />
      </DialogField>
      <WordsFields v-if="rule.kind === 'words'" v-model="rule.config" />
      <SpamFields v-else-if="rule.kind === 'spam'" v-model="rule.config" />
      <LinksFields v-else v-model="rule.config" />
      <AutomodTest :rule="{ kind: rule.kind, config: rule.config } as AutomodRule" :hint="rule.kind === 'spam' ? 'Only for what is in one text. How fast somebody writes cannot be tested here.' : 'Tests what is in the form now, also before you save it.'" />
    </div>

    <div :class="cardClass">
      <h4 class="text-sm font-semibold text-white">What happens</h4>
      <SettingsSwitch v-model="rule.block" label="Block the message" description="The member reads why and keeps the text, to change it." />
      <DialogField v-if="rule.block" v-slot="{ id, fieldClass }" label="What the member reads (optional)">
        <input :id="id" v-model="rule.message" type="text" :maxlength="LIMITS.message" placeholder="The usual reason" :class="fieldClass" class="border-white/10! bg-zinc-950!" />
      </DialogField>
      <AlertChannelField v-model="rule.alert_channel_id" :public-channel-ids="settings.public_channel_ids" :initial="initialAlertChannel" />
      <DialogField v-slot="{ id, fieldClass }" label="Time out the member" :hint="settings.can_time_out ? '' : 'You need the permission to time out members for this.'">
        <select :id="id" v-model="rule.timeout_seconds" :disabled="!settings.can_time_out && rule.timeout_seconds === null" :class="fieldClass" class="border-white/10! bg-zinc-950! disabled:opacity-60">
          <option :value="null">No timeout</option>
          <option v-for="span in spans" :key="span" :value="span" :disabled="!settings.can_time_out">{{ formatSpan(span) }}</option>
        </select>
      </DialogField>
      <p v-if="!does" class="text-sm text-amber-200" role="status">Choose at least one of these.</p>
    </div>

    <div :class="cardClass">
      <h4 class="text-sm font-semibold text-white">Exceptions</h4>
      <p class="-mt-3 text-sm text-zinc-400">Admins, and members who may manage messages in a channel, are never checked there.</p>
      <ChipSelect v-model="rule.exempt_role_ids" label="Roles" add="Add role" :options="roles" :max="LIMITS.exempt" />
      <ChipSelect v-model="rule.exempt_channel_ids" label="Channels" add="Add channel" :options="channels" :max="LIMITS.exempt" />
    </div>
  </div>
</template>
