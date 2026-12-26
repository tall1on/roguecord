<script setup lang="ts">
import type { ChipOption } from '../../../common/ChipSelect.vue'
import { type Choice, COMMUNITY_LIMITS as LIMITS } from '../../../../utils/communitySettings'
import ChipSelect from '../../../common/ChipSelect.vue'

defineProps<{ number: number; roles: ChipOption[]; channels: ChipOption[] }>()
const choice = defineModel<Choice>({ required: true })
const inputClass = 'w-full rounded-lg border border-white/10 bg-zinc-950 p-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50'
</script>

<template>
  <div class="space-y-3">
    <input v-model="choice.label" type="text" :maxlength="LIMITS.label" :aria-label="`Answer ${number}`" placeholder="Answer" :class="inputClass" class="font-medium" />
    <input v-model="choice.description" type="text" :maxlength="LIMITS.choiceDescription" :aria-label="`Description of answer ${number}`" placeholder="Description (optional)" :class="inputClass" />
    <ChipSelect v-model="choice.role_ids" label="Gives roles" add="Add role" :options="roles" :max="LIMITS.perChoice" />
    <ChipSelect v-model="choice.channel_ids" label="Points to channels" add="Add channel" :options="channels" :max="LIMITS.perChoice" />
  </div>
</template>
