<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { BITRATE, MAX_PASSWORD_LENGTH, MAX_USER_LIMIT } from '../../../utils/voiceChannels'
import type { ChannelSettingsTarget } from '../channelSections'
import SaveBar from '../SaveBar.vue'

/** User limit, audio quality and password of a voice or drive channel. */
const props = defineProps<{ target: ChannelSettingsTarget }>()
const emit = defineEmits<{ dirty: [value: boolean] }>()
const chat = useChatStore()

const channel = computed(() => chat.channels.find(({ id }) => id === props.target.id))
const currentLimit = computed(() => channel.value?.user_limit ?? 0)
const currentBitrate = computed(() => channel.value?.audio_bitrate ?? BITRATE.max)
const userLimit = ref(0)
const bitrate = ref(BITRATE.max)
const password = ref('')
const removePassword = ref(false)
const error = ref('')
const saved = ref(false)
const saving = ref(false)

// Somebody else can change one of them meanwhile. The other one keeps what was entered here.
watch(currentLimit, (value) => { userLimit.value = value }, { immediate: true })
watch(currentBitrate, (value) => { bitrate.value = value }, { immediate: true })
watch(password, (value) => { if (value) removePassword.value = false })

const isValidLimit = computed(() => Number.isInteger(userLimit.value) && userLimit.value >= 0 && userLimit.value <= MAX_USER_LIMIT)
const isDirty = computed(() => userLimit.value !== currentLimit.value || bitrate.value !== currentBitrate.value || !!password.value || removePassword.value)
watch(isDirty, (value) => {
  if (value) saved.value = false
  emit('dirty', value)
})

const discard = () => {
  userLimit.value = currentLimit.value
  bitrate.value = currentBitrate.value
  password.value = ''
  removePassword.value = false
  error.value = ''
}

const save = async () => {
  if (saving.value || !isDirty.value) return
  error.value = isValidLimit.value ? '' : `The user limit has to be 0 to ${MAX_USER_LIMIT}`
  if (error.value) return
  saving.value = true
  try {
    await chat.request('update_voice_channel', {
      channel_id: props.target.id,
      user_limit: userLimit.value,
      audio_bitrate: bitrate.value >= BITRATE.max ? null : bitrate.value,
      ...(password.value ? { password: password.value } : removePassword.value ? { password: null } : {})
    }, ({ type, payload }) => type === 'voice_channel_updated' && payload.channel_id === props.target.id ? true : null)
    password.value = ''
    removePassword.value = false
    saved.value = true
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Could not save the settings'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="max-w-2xl space-y-6" @submit.prevent="save">
    <label class="block">
      <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">User limit</span>
      <input v-model.number="userLimit" type="number" inputmode="numeric" min="0" :max="MAX_USER_LIMIT" step="1" class="w-28 rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium text-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500" />
      <span class="mt-2 block text-xs text-zinc-500">0 is no limit. Members who can move others get in anyway.</span>
    </label>

    <label class="block">
      <span class="mb-2 flex justify-between text-xs font-bold uppercase tracking-wider text-zinc-400">Audio quality <span class="normal-case tracking-normal text-zinc-200">{{ bitrate >= BITRATE.max ? 'Best' : `${bitrate} kbit/s` }}</span></span>
      <input v-model.number="bitrate" type="range" :min="BITRATE.min" :max="BITRATE.max" :step="BITRATE.step" class="w-full accent-indigo-500" />
      <span class="mt-1 block text-xs text-zinc-500">64 kbit/s is good for speech. Lower values help with slow connections.</span>
    </label>

    <div>
      <label class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Password</span>
        <input v-model="password" type="password" autocomplete="new-password" :maxlength="MAX_PASSWORD_LENGTH" :disabled="removePassword" :placeholder="channel?.has_password ? 'Has a password. Type a new one to change it.' : 'No password'" class="w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium text-white placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-indigo-500 disabled:opacity-50" />
      </label>
      <label v-if="channel?.has_password" class="mt-2 flex items-center gap-2 text-sm text-zinc-300">
        <input v-model="removePassword" type="checkbox" class="accent-indigo-500" :disabled="!!password" /> Remove the password
      </label>
    </div>

    <button type="submit" class="hidden" tabindex="-1">Save</button>
  </form>
  <SaveBar :dirty="isDirty" :saving="saving" :saved="saved" :error="error" @save="save" @discard="discard" />
</template>
