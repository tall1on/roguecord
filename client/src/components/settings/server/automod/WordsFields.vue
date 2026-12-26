<script setup lang="ts">
import { computed, ref } from 'vue'
import { AUTOMOD_LIMITS as LIMITS, readLines, type WordsConfig } from '../../../../utils/automodRules'
import type { WordListName } from '../../../../utils/wordLists'
import DialogField from '../../../dialogs/DialogField.vue'
import SettingsSwitch from '../../user/SettingsSwitch.vue'

const config = defineModel<WordsConfig>({ required: true })

const words = ref(config.value.words.join('\n'))
const allowed = ref(config.value.allowed.join('\n'))
const set = (change: Partial<WordsConfig>) => { config.value = { ...config.value, ...change } }
const apply = () => set({ words: readLines(words.value), allowed: readLines(allowed.value) })
const tooLong = computed(() => [...config.value.words, ...config.value.allowed].find((word) => word.length > LIMITS.wordLength))

const LISTS: WordListName[] = ['Insults (English)', 'Insults (German)', 'Sexual words (English)', 'Sexual words (German)']
const addList = async (name: WordListName) => {
  const { WORD_LISTS } = await import('../../../../utils/wordLists')
  words.value = readLines(`${words.value}\n${WORD_LISTS[name].join('\n')}`).join('\n')
  apply()
}
</script>

<template>
  <div class="space-y-4">
    <DialogField v-slot="{ id, fieldClass }" label="Words and phrases" hint="One per line. Capitals, accents, look-alike letters and spaces between letters make no difference. Only whole words count: write a * at the start or end for any letters there, such as *word*. For languages without spaces, always do that.">
      <textarea :id="id" v-model="words" rows="8" spellcheck="false" autocapitalize="none" :class="fieldClass" class="custom-scrollbar border-white/10! bg-zinc-950! font-mono" @input="apply" />
    </DialogField>
    <div>
      <p class="mb-2 text-xs text-zinc-500">Add a small list to start with. Read it and remove what does not fit. There is no list of slurs: a short one would only look safe, so write down yourself what must not appear here.</p>
      <div class="flex flex-wrap gap-2">
        <button v-for="name in LISTS" :key="name" type="button" class="min-h-9 rounded-lg bg-zinc-800 px-3 text-sm font-medium text-zinc-200 hover:bg-zinc-700 touch:min-h-11" @click="addList(name)">{{ name }}</button>
      </div>
    </div>
    <DialogField v-slot="{ id, fieldClass }" label="Always allowed" hint="Words and phrases that are fine although they contain one from above.">
      <textarea :id="id" v-model="allowed" rows="3" spellcheck="false" autocapitalize="none" :class="fieldClass" class="custom-scrollbar border-white/10! bg-zinc-950! font-mono" @input="apply" />
    </DialogField>
    <p v-if="tooLong" class="text-sm text-rose-300" role="alert">“{{ tooLong.slice(0, 40) }}…” is longer than {{ LIMITS.wordLength }} characters.</p>
    <SettingsSwitch
      :model-value="config.check_names" label="Check names too" description="Refuses new members with such a name, and such nicknames. Members from before stay."
      @update:model-value="set({ check_names: $event })"
    />
  </div>
</template>
