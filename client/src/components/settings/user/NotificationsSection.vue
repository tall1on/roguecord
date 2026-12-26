<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { soundWhileReading, useNotificationsStore } from '../../../stores/notifications'
import { desktopNotifications, enableDesktopNotifications, notificationPrivacy } from '../../../utils/desktopNotifications'
import { LEVEL_LABELS, MUTE_DURATIONS } from '../../../utils/notificationLabels'
import type { NotificationLevel } from '../../../utils/notificationRules'
import { mutedSounds, playSound, SOUNDS, type SoundId } from '../../../utils/sounds'
import { formatDateTime } from '../../../utils/timeFormat'
import SettingsSwitch from './SettingsSwitch.vue'

const chatStore = useChatStore()
const notifications = useNotificationsStore()
const problem = ref('')

const setDesktop = async (enabled: boolean) => {
  problem.value = ''
  if (enabled) problem.value = await enableDesktopNotifications() ?? ''
  else desktopNotifications.value = false
}

const server = computed(() => notifications.get(null))
const level = computed(() => server.value?.level ?? 'all')
const levels = Object.entries(LEVEL_LABELS) as [NotificationLevel, string][]
const mutedUntil = computed(() => server.value?.muted_until ? `Muted until ${formatDateTime(new Date(server.value.muted_until))}` : 'Muted')

/** Channels with settings of their own, to find them again. */
const channels = computed(() => notifications.settings.flatMap((setting) => {
  const channel = chatStore.channels.find(({ id }) => id === setting.channel_id)
  if (!channel) return []
  const parts = [
    ...(setting.level ? [LEVEL_LABELS[setting.level]] : []),
    ...(notifications.isChannelMuted(channel.id) && setting.muted_until !== null ? ['Muted'] : []),
    ...(setting.suppress_everyone === null ? [] : [setting.suppress_everyone ? '@everyone ignored' : '@everyone allowed'])
  ]
  return parts.length ? [{ id: channel.id, name: `${channel.type === 'thread' ? '' : '#'}${channel.name}`, text: parts.join(', ') }] : []
}))
// Threads are only known by name when they are open somewhere.
watchEffect(() => { for (const { channel_id: id } of notifications.settings) if (id && !chatStore.channels.some((channel) => channel.id === id)) chatStore.askForThread(id) })
const resetChannel = (id: string) => notifications.change(id, { level: null, suppress_everyone: null, mute_for: null })

const sounds = Object.entries(SOUNDS) as [SoundId, { label: string }][]
const setSound = (id: SoundId, on: boolean) => { mutedSounds.value = on ? mutedSounds.value.filter((entry) => entry !== id) : [...mutedSounds.value, id] }
</script>

<template>
  <div class="max-w-2xl space-y-6">
    <section class="space-y-4 rounded-xl border border-white/5 bg-zinc-900 p-5">
      <h3 class="text-sm font-bold text-white">This device</h3>
      <SettingsSwitch :model-value="desktopNotifications" label="Desktop notifications" description="Shown when you are not looking at the channel. A click opens it." @update:model-value="setDesktop" />
      <p v-if="problem" role="alert" class="text-sm text-red-400">{{ problem }}</p>
      <label v-if="desktopNotifications" class="flex flex-wrap items-center justify-between gap-3 text-sm font-medium text-zinc-200">What they show
        <select v-model="notificationPrivacy" class="rounded-lg border border-white/10 bg-zinc-950 p-2 text-sm text-white">
          <option value="text">Sender, channel and text</option>
          <option value="sender">Only sender and channel</option>
          <option value="nothing">Only that there is a message</option>
        </select>
      </label>
      <p class="text-xs text-zinc-500">While your status is Do Not Disturb, there are no notifications and no message sounds.</p>
    </section>

    <section class="space-y-4 rounded-xl border border-white/5 bg-zinc-900 p-5">
      <h3 class="text-sm font-bold text-white">Sounds on this device</h3>
      <div v-for="[id, { label }] in sounds" :key="id" class="flex items-center gap-4">
        <SettingsSwitch class="flex-1" :model-value="!mutedSounds.includes(id)" :label="label" @update:model-value="setSound(id, $event)" />
        <button type="button" class="rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700" :aria-label="`Play: ${label}`" @click="playSound(id, { test: true })">Play</button>
      </div>
      <SettingsSwitch v-model="soundWhileReading" label="Also for the channel I am reading" />
    </section>

    <section class="space-y-4 rounded-xl border border-white/5 bg-zinc-900 p-5">
      <h3 class="text-sm font-bold text-white">{{ chatStore.server?.title || 'Server' }}</h3>
      <p v-if="!notifications.available" class="text-sm text-zinc-500">Connect to a server that supports these settings.</p>
      <template v-else>
        <p class="text-xs text-zinc-500">These count on all your devices. Channels can have their own: right-click one, or hold it on a phone.</p>
        <fieldset>
          <legend class="mb-2 text-sm font-medium text-zinc-200">Notify me about</legend>
          <div class="flex flex-wrap gap-2">
            <label v-for="[value, label] in levels" :key="value" class="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-200">
              <input type="radio" name="notification-level" :value="value" :checked="level === value" class="size-4 accent-indigo-500" @change="notifications.change(null, { level: value })" />{{ label }}
            </label>
          </div>
        </fieldset>
        <SettingsSwitch :model-value="server?.suppress_everyone ?? false" label="Ignore @everyone" @update:model-value="notifications.change(null, { suppress_everyone: $event })" />
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <template v-if="notifications.isServerMuted">
            <span class="mr-2 font-medium text-zinc-200">{{ mutedUntil }}</span>
            <button type="button" class="rounded-lg bg-zinc-800 px-3 py-1.5 font-medium text-zinc-200 hover:bg-zinc-700" @click="notifications.change(null, { mute_for: null })">Unmute</button>
          </template>
          <template v-else>
            <span class="mr-2 font-medium text-zinc-200">Mute the server</span>
            <button v-for="[label, seconds] in MUTE_DURATIONS" :key="seconds" type="button" class="rounded-lg bg-zinc-800 px-3 py-1.5 font-medium text-zinc-200 hover:bg-zinc-700" @click="notifications.change(null, { mute_for: seconds })">{{ label }}</button>
          </template>
        </div>
        <div v-if="channels.length">
          <h4 class="mb-2 text-sm font-medium text-zinc-200">Channels with their own settings</h4>
          <ul class="divide-y divide-white/5">
            <li v-for="channel in channels" :key="channel.id" class="flex items-center gap-3 py-2 text-sm">
              <span class="min-w-0 flex-1"><span class="block truncate font-medium text-zinc-200">{{ channel.name }}</span><span class="text-xs text-zinc-500">{{ channel.text }}</span></span>
              <button type="button" class="rounded-lg px-3 py-1.5 font-medium text-zinc-400 hover:bg-zinc-800 hover:text-white" :aria-label="`Reset ${channel.name}`" @click="resetChannel(channel.id)">Reset</button>
            </li>
          </ul>
        </div>
      </template>
    </section>
  </div>
</template>
