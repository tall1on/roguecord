<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore } from '../../../../stores/chat'
import { HIDDEN_CHANNEL } from '../../../../utils/automodRules'
import DialogField from '../../../dialogs/DialogField.vue'

/** Where AutoMod reports something. */
const props = defineProps<{ publicChannelIds: string[]; initial: string | null }>()
const channelId = defineModel<string | null>({ required: true })

const chat = useChatStore()
const channels = computed(() => chat.activeServerChannels.filter(({ type }) => type === 'text'))
const isPublic = computed(() => channelId.value !== null && props.publicChannelIds.includes(channelId.value))
</script>

<template>
  <div>
    <DialogField v-slot="{ id, fieldClass }" label="Send an alert to">
      <select :id="id" v-model="channelId" :class="fieldClass" class="border-white/10! bg-zinc-950!">
        <option :value="null">No alert</option>
        <option v-if="initial === HIDDEN_CHANNEL" :value="HIDDEN_CHANNEL">A channel that you cannot see</option>
        <option v-for="channel in channels" :key="channel.id" :value="channel.id">#{{ channel.name }}</option>
      </select>
    </DialogField>
    <p v-if="isPublic" class="mt-2 rounded-lg border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-xs text-amber-200" role="status">Everybody on this server can read this channel, so everybody can read the alerts. Choose one that only your moderators see.</p>
  </div>
</template>
