<script setup lang="ts">
import { ref } from 'vue'
import { type LinksConfig, readLines } from '../../../../utils/automodRules'
import DialogField from '../../../dialogs/DialogField.vue'

const config = defineModel<LinksConfig>({ required: true })

const OPTIONS: { only: LinksConfig['only']; label: string; description: string }[] = [
  { only: 'all', label: 'All links', description: 'Except to the addresses below.' },
  { only: 'invites', label: 'Only invites', description: 'To servers of this app and of Discord.' }
]
const hosts = ref(config.value.allowed_hosts.join('\n'))
const set = (change: Partial<LinksConfig>) => { config.value = { ...config.value, ...change } }
</script>

<template>
  <div class="space-y-4">
    <fieldset class="space-y-2">
      <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Which links</legend>
      <label v-for="option in OPTIONS" :key="option.only" class="flex cursor-pointer items-start gap-3 rounded-lg border p-3" :class="config.only === option.only ? 'border-indigo-500/50 bg-indigo-500/10' : 'border-white/5 bg-zinc-950/50 hover:border-white/10'">
        <input type="radio" name="links" class="mt-0.5 size-4 accent-indigo-500" :checked="config.only === option.only" @change="set({ only: option.only })" />
        <span><span class="block text-sm font-medium text-white">{{ option.label }}</span><span class="mt-0.5 block text-xs text-zinc-400">{{ option.description }}</span></span>
      </label>
    </fieldset>
    <DialogField v-slot="{ id, fieldClass }" label="Allowed addresses" hint="One per line, such as example.com. Everything below it, such as www.example.com, is allowed too.">
      <textarea :id="id" v-model="hosts" rows="4" spellcheck="false" autocapitalize="none" :class="fieldClass" class="custom-scrollbar border-white/10! bg-zinc-950! font-mono" @input="set({ allowed_hosts: readLines(hosts) })" />
    </DialogField>
  </div>
</template>
