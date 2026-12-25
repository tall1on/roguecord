<script setup lang="ts">
import { computed, useId } from 'vue'
import { Check, Slash, X } from 'lucide-vue-next'
import type { ServerPermissionMetadata } from '../../../utils/serverPermissions'
import type { RuleState } from '../../../utils/permissionView'

const props = defineProps<{
  permission: ServerPermissionMetadata
  state: RuleState
  /** What applies without a rule here, and why. */
  inherited: { granted: boolean; reason: string }
  changed: boolean
  /** Why it cannot be changed. */
  locked: string
}>()
const emit = defineEmits<{ change: [state: RuleState] }>()

const name = useId()
const choices = [
  { state: 'deny', label: 'Deny', icon: X, active: 'bg-rose-500 text-white' },
  { state: 'inherit', label: 'Inherit', icon: Slash, active: 'bg-zinc-600 text-white' },
  { state: 'allow', label: 'Allow', icon: Check, active: 'bg-emerald-600 text-white' }
] as const
const summary = computed(() => {
  if (props.state === 'allow') return 'Allowed here'
  if (props.state === 'deny') return 'Denied here'
  return `Inherited: ${props.inherited.granted ? 'yes' : 'no'}. ${props.inherited.reason}.`
})
</script>

<template>
  <div class="flex items-center gap-3 border-b border-white/5 py-3 last:border-0 phone:flex-wrap phone:gap-2">
    <div class="min-w-0 flex-1 phone:basis-full">
      <p class="text-sm font-semibold text-zinc-100">{{ permission.label }}<span v-if="changed" class="ml-1.5 text-amber-300" title="Not saved yet" aria-label="not saved yet">•</span></p>
      <p class="mt-0.5 text-xs leading-5 text-zinc-500">{{ permission.description }}</p>
      <p class="mt-0.5 break-words text-xs leading-5" :class="state === 'allow' ? 'text-emerald-300' : state === 'deny' ? 'text-rose-300' : 'text-zinc-400'">{{ summary }}</p>
      <p v-if="locked" class="mt-0.5 text-xs text-amber-200/80">{{ locked }}</p>
    </div>
    <fieldset class="flex shrink-0 overflow-hidden rounded-lg border border-white/10" :class="locked ? 'opacity-50' : ''" :disabled="!!locked">
      <legend class="sr-only">{{ permission.label }}</legend>
      <label
        v-for="choice in choices"
        :key="choice.state"
        class="grid h-8 w-10 place-items-center transition-colors focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-indigo-400 touch:h-11 touch:w-14"
        :class="[state === choice.state ? choice.active : 'bg-zinc-950 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200', locked ? 'cursor-not-allowed' : 'cursor-pointer']"
        :title="choice.label"
      >
        <input type="radio" class="sr-only" :name="name" :value="choice.state" :checked="state === choice.state" :aria-label="choice.label" @change="emit('change', choice.state)" />
        <component :is="choice.icon" class="h-4 w-4" />
      </label>
    </fieldset>
  </div>
</template>
