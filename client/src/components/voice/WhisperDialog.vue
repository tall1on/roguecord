<script setup lang="ts">
import { computed } from 'vue'
import { Volume2 } from 'lucide-vue-next'
import KeybindInput from '../access/KeybindInput.vue'
import AppAvatar from '../common/AppAvatar.vue'
import { useChatStore } from '../../stores/chat'
import { useKeybindsStore } from '../../stores/keybinds'
import { useWebRtcStore } from '../../stores/webrtc'
import { useWhisperStore } from '../../stores/whisper'
import { isCallChannel } from '../../utils/voiceChannels'
import DialogFrame from '../ui/DialogFrame.vue'

const emit = defineEmits<{ close: [] }>()
const chat = useChatStore()
const rtc = useWebRtcStore()
const whisper = useWhisperStore()
const keybinds = useKeybindsStore()

const channels = computed(() => chat.activeServerChannels.filter((channel) => isCallChannel(channel) && chat.canInChannel(channel.id, 'whisper')))
/** People in calls, and those chosen earlier. */
const people = computed(() => {
  const inCalls = new Set(channels.value.flatMap(({ id }) => (rtc.channelParticipants.get(id) ?? []).map((user) => user.id)))
  return chat.users.filter(({ id }) => id !== chat.currentUser?.id && (inCalls.has(id) || whisper.targets.userIds.includes(id)))
})
const blocked = computed(() => chat.users.filter(({ id }) => whisper.blockedIds.includes(id)))
</script>

<template>
  <DialogFrame title="Whisper" description="Hold the key or the Whisper button, and only those chosen here hear you." @close="emit('close')">
    <div class="space-y-6 text-sm">
      <fieldset>
        <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Channels</legend>
        <label v-for="channel in channels" :key="channel.id" class="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-zinc-900 phone:min-h-11">
          <input type="checkbox" class="accent-indigo-500" :checked="whisper.targets.channelIds.includes(channel.id)" @change="whisper.toggleTarget('channelIds', channel.id)" />
          <Volume2 class="h-4 w-4 shrink-0 text-zinc-500" /><span class="truncate">{{ channel.name }}</span>
        </label>
      </fieldset>
      <fieldset>
        <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">People</legend>
        <label v-for="user in people" :key="user.id" class="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-zinc-900 phone:min-h-11">
          <input type="checkbox" class="accent-indigo-500" :checked="whisper.targets.userIds.includes(user.id)" @change="whisper.toggleTarget('userIds', user.id)" />
          <AppAvatar :src="user.avatar_url" :fallback="user.username" wrapper-class="h-6 w-6 shrink-0 rounded-full bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-[10px] font-bold" image-class="h-full w-full rounded-full object-cover" />
          <span class="truncate">{{ user.username }}</span>
        </label>
        <p v-if="!people.length" class="px-2 text-xs text-zinc-500">Nobody else is in a call right now.</p>
      </fieldset>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <h3 class="text-xs font-bold uppercase tracking-wider text-zinc-400">Key to hold</h3>
          <p v-if="keybinds.conflictsOf('whisper').length" role="alert" class="mt-1 text-xs text-amber-300">Another action has the same key.</p>
        </div>
        <KeybindInput :model-value="keybinds.bindings.whisper" label="Whisper" hold @update:model-value="keybinds.setBinding('whisper', $event)" />
      </div>
      <div v-if="blocked.length">
        <h3 class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Blocked</h3>
        <div v-for="user in blocked" :key="user.id" class="flex items-center justify-between gap-3 px-2 py-1">
          <span class="truncate">{{ user.username }}</span>
          <button type="button" class="shrink-0 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-700" @click="whisper.setBlocked(user.id, false)">Unblock</button>
        </div>
      </div>
    </div>
    <template #actions>
      <button type="button" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500" @click="emit('close')">Done</button>
    </template>
  </DialogFrame>
</template>
