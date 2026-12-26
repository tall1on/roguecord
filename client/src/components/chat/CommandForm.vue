<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, useId } from 'vue'
import { useChatStore } from '../../stores/chat'
import { useSlashCommandStore } from '../../stores/slashCommands'
import { errorText } from '../../utils/accessTypes'
import { readCommandValues, type CommandOption, type SlashCommand } from '../../utils/slashCommands'
import MemberPicker from '../common/MemberPicker.vue'

/** The options of a command, above the input. Enter uses it, Escape closes it. */
const props = defineProps<{ channelId: string; command: SlashCommand }>()
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const commands = useSlashCommandStore()
const id = useId()
const form = ref<HTMLFormElement | null>(null)
const values = reactive<Record<string, string>>({})
const busy = ref(false)
const error = ref('')
const botName = computed(() => chat.users.find((user) => user.id === props.command.bot_id)?.username ?? 'a bot')

const choicesOf = (option: CommandOption): { value: string; label: string }[] | null => {
  if (option.type === 'boolean') return [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]
  if (option.type === 'channel') return chat.channels.map((channel) => ({ value: channel.id, label: `${channel.type === 'text' ? '#' : ''}${channel.name}` }))
  if (option.type === 'role') return chat.serverRoles.map((role) => ({ value: role.id, label: role.name }))
  return null
}
const fields = computed(() => props.command.options.map((option) => ({ ...option, choices: choicesOf(option) })))

const focusFirst = () => form.value?.querySelector<HTMLElement>('input, select, button[type=submit]')?.focus()
onMounted(() => void nextTick(focusFirst))

const submit = async () => {
  if (busy.value) return
  const missing = props.command.options.find(({ name, required }) => required && !values[name]?.trim())
  error.value = missing ? `${missing.name} is needed.` : ''
  if (missing) return
  busy.value = true
  try {
    await commands.use(props.channelId, props.command, readCommandValues(props.command.options, values))
    emit('close')
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    busy.value = false
  }
}

const fieldClass = 'min-h-9 w-full rounded-lg border border-white/5 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-200 outline-hidden placeholder:text-zinc-600 focus:ring-1 focus:ring-indigo-500 phone:min-h-11'
</script>

<template>
  <form ref="form" class="rounded-lg border border-indigo-500/20 bg-zinc-900 p-3" :aria-label="`Command /${command.name}`" @submit.prevent="submit" @keydown.esc.prevent.stop="emit('close')">
    <p class="flex min-w-0 items-baseline gap-2 text-sm"><span class="shrink-0 font-semibold text-indigo-300">/{{ command.name }}</span><span class="min-w-0 truncate text-zinc-400">{{ command.description }} · {{ botName }}</span></p>
    <div v-if="fields.length" class="custom-scrollbar -mx-1 mt-2.5 grid max-h-[40vh] gap-3 overflow-y-auto px-1 pb-1 sm:grid-cols-2">
      <div v-for="option in fields" :key="option.name" class="min-w-0">
        <label :for="`${id}-${option.name}`" class="mb-1 block text-xs text-zinc-400"><span class="font-semibold text-zinc-200">{{ option.name }}</span><span v-if="option.required" class="text-red-400" aria-hidden="true"> *</span> {{ option.description }}</label>
        <MemberPicker v-if="option.type === 'user'" class="member-field" :id="`${id}-${option.name}`" :model-value="values[option.name] || null" :label="option.name" :placeholder="option.required ? 'Choose a member' : 'Nobody'" @update:model-value="values[option.name] = $event ?? ''" />
        <select v-else-if="option.choices" :id="`${id}-${option.name}`" v-model="values[option.name]" :required="option.required" :class="fieldClass">
          <option :value="undefined">{{ option.required ? 'Choose' : 'Not set' }}</option>
          <option v-for="choice in option.choices" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
        </select>
        <input
          v-else
          :id="`${id}-${option.name}`"
          :value="values[option.name] ?? ''"
          :type="option.type === 'string' ? 'text' : 'number'"
          :step="option.type === 'integer' ? 1 : 'any'"
          :maxlength="option.type === 'string' ? 2000 : undefined"
          :required="option.required"
          autocomplete="off"
          :class="fieldClass"
          @input="values[option.name] = ($event.target as HTMLInputElement).value"
        />
      </div>
    </div>
    <p v-if="error" role="alert" class="mt-2 text-sm text-red-400">{{ error }}</p>
    <div class="mt-3 flex gap-2">
      <button type="submit" class="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white enabled:hover:bg-indigo-500 disabled:opacity-60 phone:min-h-11" :disabled="busy">Run</button>
      <button type="button" class="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:text-white phone:min-h-11" @click="emit('close')">Cancel</button>
    </div>
  </form>
</template>

<style scoped>
/* The form is at the bottom of the window, so there is no room for a list below it. */
.member-field :deep(ul) {
  position: static;
  max-height: 9rem;
}
</style>
