<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Play, SmilePlus, Trash2 } from 'lucide-vue-next'
import { useChatStore } from '../../../stores/chat'
import { useExpressionsStore } from '../../../stores/expressions'
import { useSoundboardStore } from '../../../stores/soundboard'
import { openEmojiPicker } from '../../../ui/emojiPicker'
import { type Expression, EXPRESSION_LABELS, MAX_EXPRESSION_NAME, nameRule, readExpressionName } from '../../../utils/expressions'

/** One emoji, sticker or sound. Changes are saved as soon as a field is left. */
const props = defineProps<{ entry: Expression }>()

const chat = useChatStore()
const expressions = useExpressionsStore()
const soundboard = useSoundboardStore()
const name = ref(props.entry.name)
const volume = ref(props.entry.volume)
const error = ref('')
const saving = ref(false)
const mayChange = computed(() => expressions.mayChange(props.entry))
const label = computed(() => EXPRESSION_LABELS[props.entry.kind].one)
const creator = computed(() => chat.users.find(({ id }) => id === props.entry.creatorId)?.username ?? 'a former member')
watch(() => props.entry.name, (next) => { name.value = next })
watch(() => props.entry.volume, (next) => { volume.value = next })

const save = async (values: { name?: string; emoji?: string | null; volume?: number }) => {
  saving.value = true
  error.value = ''
  try {
    await expressions.update(props.entry.id, values)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Could not save the change'
    volume.value = props.entry.volume
  } finally {
    saving.value = false
  }
}
const saveName = async () => {
  if (saving.value) return
  error.value = ''
  if (name.value === props.entry.name) return
  const next = readExpressionName(props.entry.kind, name.value)
  if (!next) error.value = nameRule(props.entry.kind)
  else await save({ name: next })
}
const resetName = () => {
  name.value = props.entry.name
  error.value = ''
}
const pickEmoji = () => openEmojiPicker({
  title: `Emoji for ${props.entry.name}`,
  clearLabel: props.entry.emoji ? 'No emoji' : undefined,
  onSelect: ({ i }) => void save({ emoji: i }),
  onClear: () => void save({ emoji: null })
})
const remove = async () => {
  if (!window.confirm(`Delete the ${label.value} ${props.entry.name}? Messages that use it keep its name.`)) return
  error.value = ''
  try {
    await expressions.remove(props.entry.id)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Could not delete it'
  }
}
</script>

<template>
  <li class="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
    <button v-if="entry.kind === 'sound'" type="button" class="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-zinc-800 text-zinc-300 transition-colors hover:bg-indigo-600 hover:text-white" :aria-label="`Listen to ${entry.name}`" title="Listen" @click="soundboard.preview({ ...entry, volume })">
      <Play class="h-4 w-4" />
    </button>
    <img v-else :src="entry.url" :alt="entry.name" loading="lazy" class="shrink-0 object-contain" :class="entry.kind === 'sticker' ? 'h-16 w-16' : 'h-10 w-10'" />
    <button v-if="entry.kind !== 'emoji'" type="button" class="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/10 bg-zinc-950 text-zinc-500 transition-colors enabled:hover:text-white" :disabled="!mayChange || saving" :aria-label="entry.emoji ? `Change the emoji ${entry.emoji} of ${entry.name}` : `Choose an emoji for ${entry.name}`" title="Related emoji" @click="pickEmoji">
      <span v-if="entry.emoji" v-twemoji="entry.emoji" class="inline-flex text-lg leading-none"></span>
      <SmilePlus v-else class="h-4 w-4" />
    </button>
    <div class="min-w-32 flex-1">
      <input
        v-model="name"
        :aria-label="`Name of the ${label} ${entry.name}`"
        :maxlength="MAX_EXPRESSION_NAME"
        :readonly="!mayChange || saving"
        autocomplete="off"
        spellcheck="false"
        class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1.5 text-sm font-medium text-white read-only:cursor-default [&:not(:read-only)]:hover:border-white/10 focus:outline-hidden [&:not(:read-only)]:focus:border-indigo-500/50 [&:not(:read-only)]:focus:bg-zinc-950"
        @blur="saveName"
        @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
        @keydown.esc.stop="resetName"
      />
      <p class="truncate px-2 text-xs text-zinc-500">by {{ creator }}</p>
    </div>
    <label v-if="entry.kind === 'sound'" class="flex shrink-0 items-center gap-2 text-xs text-zinc-400">
      <span class="sr-only">Volume of {{ entry.name }}</span>
      <input v-model.number="volume" type="range" min="1" max="100" class="w-24 accent-indigo-500" :disabled="!mayChange || saving" @change="save({ volume })" />
      <span class="w-9 text-right tabular-nums">{{ volume }}%</span>
    </label>
    <button v-if="mayChange" type="button" class="shrink-0 rounded-lg p-2 text-zinc-500 transition-colors hover:bg-red-500/10 hover:text-red-400 phone:p-3" :aria-label="`Delete ${entry.name}`" title="Delete" @click="remove"><Trash2 class="h-4 w-4" /></button>
    <p v-if="error" class="w-full text-xs text-red-400" role="alert">{{ error }}</p>
  </li>
</template>
