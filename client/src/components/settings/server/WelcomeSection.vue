<script setup lang="ts">
import { computed } from 'vue'
import { useSettingsPage } from '../../../composables/useSettingsPage'
import { useChatStore } from '../../../stores/chat'
import { openServerSettings } from '../../../ui/settings'
import { COMMUNITY_LIMITS as LIMITS, DEFAULT_WELCOME_MESSAGE, type WelcomeSettings } from '../../../utils/communitySettings'
import ChipSelect from '../../common/ChipSelect.vue'
import DialogField from '../../dialogs/DialogField.vue'
import SaveBar from '../SaveBar.vue'
import SettingsSwitch from '../user/SettingsSwitch.vue'

const chat = useChatStore()
const page = useSettingsPage<WelcomeSettings, WelcomeSettings>({
  get: 'get_welcome_settings', save: 'save_welcome_settings', answer: 'welcome_settings',
  read: ({ message_enabled, message, window_enabled, description, channels }) => ({ message_enabled, message, window_enabled, description, channels })
})
const { form, dirty, saving, saved, error } = page

const welcomeChannel = computed(() => chat.channels.find(({ id }) => id === chat.server?.welcomeChannelId))
const preview = computed(() => (form.value?.message || DEFAULT_WELCOME_MESSAGE)
  .replace(/\{(user|server)\}/g, (_, name) => name === 'user' ? chat.currentUser?.username ?? '' : chat.server?.title ?? ''))
const options = computed(() => chat.activeServerChannels.filter(({ type }) => type !== 'voice' && type !== 'drive').map(({ id, name, type }) => ({ id, label: type === 'folder' ? name : `#${name}` })))
const channelIds = computed({
  get: () => form.value?.channels.map(({ id }) => id) ?? [],
  set: (ids) => {
    if (form.value) form.value.channels = ids.map((id) => form.value!.channels.find((channel) => channel.id === id) ?? { id, description: '' })
  }
})
const nameOf = (id: string) => options.value.find((option) => option.id === id)?.label ?? 'this channel'
const cardClass = 'space-y-5 rounded-xl border border-white/5 bg-zinc-900 p-5 phone:p-4'
</script>

<template>
  <div v-if="!form" class="text-sm text-zinc-400" role="status">{{ error || 'Loading…' }}</div>
  <div v-else class="max-w-3xl space-y-5 pb-6">
    <section :class="cardClass">
      <SettingsSwitch v-model="form.message_enabled" label="Announce new members" description="Posts a message for everybody when somebody joins." />
      <p class="text-sm text-zinc-400">
        {{ welcomeChannel ? `It appears in #${welcomeChannel.name}.` : 'No welcome channel is chosen, so nothing is posted.' }}
        <button type="button" class="font-medium text-indigo-300 hover:text-indigo-200" @click="openServerSettings('general-settings')">{{ welcomeChannel ? 'Change the channel' : 'Choose a channel' }}</button>
      </p>
      <DialogField v-if="form.message_enabled" v-slot="{ id, fieldClass }" label="Message" hint="{user} becomes the name of the new member and {server} that of the server. Formatting works like in other messages.">
        <textarea :id="id" v-model="form.message" rows="2" :maxlength="LIMITS.message" :placeholder="DEFAULT_WELCOME_MESSAGE" :class="fieldClass" class="border-white/10! bg-zinc-950!" />
        <p class="mt-2 whitespace-pre-wrap break-words rounded-lg bg-zinc-950/50 px-3 py-2 text-sm text-zinc-300"><span class="sr-only">Preview: </span>{{ preview }}</p>
      </DialogField>
    </section>

    <section :class="cardClass">
      <SettingsSwitch v-model="form.window_enabled" label="Show a welcome window" description="New members see it once after joining. It does not appear for whoever is already a member." />
      <template v-if="form.window_enabled">
        <DialogField v-slot="{ id, fieldClass }" label="Description">
          <textarea :id="id" v-model="form.description" rows="3" :maxlength="LIMITS.description" placeholder="What is this server about?" :class="fieldClass" class="border-white/10! bg-zinc-950!" />
        </DialogField>
        <ChipSelect v-model="channelIds" label="Recommended channels" add="Add channel" :options="options" :max="LIMITS.channels" hint="Everybody only sees those that they have access to." />
        <DialogField v-for="channel in form.channels" :key="channel.id" v-slot="{ id, fieldClass }" :label="`What is in ${nameOf(channel.id)} (optional)`">
          <input :id="id" v-model="channel.description" type="text" :maxlength="LIMITS.channelDescription" :class="fieldClass" class="border-white/10! bg-zinc-950!" />
        </DialogField>
      </template>
    </section>
    <SaveBar :dirty="dirty" :saving="saving" :saved="saved" :error="error" @save="page.save" @discard="page.discard" />
  </div>
</template>
