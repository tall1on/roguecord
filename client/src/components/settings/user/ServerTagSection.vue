<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { useServerTagsStore } from '../../../stores/serverTags'
import { isLocalAddress, showAddress } from '../../../utils/serverTags'
import ServerTag from '../../common/ServerTag.vue'

const chat = useChatStore()
const tags = useServerTagsStore()
const chosen = computed({ get: () => tags.selected, set: tags.wear })
/** Why others do not see it here, although it is chosen. */
const hint = computed(() => {
  if (!chosen.value || !chat.currentUser) return ''
  if (tags.problem) return tags.problem
  if (!tags.supported) return 'The open server is too old to show tags.'
  return !tags.showsForeign && chosen.value !== chat.activeConnectionId ? 'The open server does not show tags of other servers.' : ''
})
const optionClass = (isChosen: boolean) => isChosen ? 'border-indigo-500/50 bg-indigo-500/10' : 'border-white/5 bg-zinc-900 hover:border-white/10'
</script>

<template>
  <div class="max-w-2xl space-y-5">
    <fieldset class="space-y-2">
      <legend class="sr-only">Which tag you wear</legend>
      <label class="flex cursor-pointer items-center gap-3 rounded-xl border p-4 transition-colors" :class="optionClass(!chosen)">
        <input v-model="chosen" type="radio" name="server-tag" value="" class="size-4 accent-indigo-500" />
        <span class="text-sm font-medium text-white">No tag</span>
      </label>
      <label v-for="connection in tags.available" :key="connection.id" class="flex cursor-pointer items-center gap-3 rounded-xl border p-4 transition-colors" :class="optionClass(chosen === connection.id)">
        <input v-model="chosen" type="radio" name="server-tag" :value="connection.id" class="size-4 shrink-0 accent-indigo-500" />
        <span class="min-w-0 flex-1">
          <span class="flex items-center gap-2 text-sm font-medium text-white"><span class="truncate">{{ connection.name }}</span><ServerTag :tag="connection.tag!" plain /></span>
          <span class="mt-1 block truncate font-mono text-xs text-zinc-500">{{ showAddress(connection.address) }}</span>
          <span v-if="isLocalAddress(connection.address)" class="mt-1 block text-xs text-amber-200">This address only works on this computer, so nobody else can join with it.</span>
        </span>
      </label>
    </fieldset>
    <p v-if="hint" role="status" class="text-sm text-amber-200">{{ hint }}</p>
    <p v-if="!tags.available.length" class="text-sm text-zinc-400">None of your servers has a tag yet. An admin can give it one in the server settings.</p>
    <p class="text-xs text-zinc-500">The tag comes with the address of its server, so that others can join. Servers that are not open hear of a change the next time you open them.</p>
  </div>
</template>
