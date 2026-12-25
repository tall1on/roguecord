<script setup lang="ts">
import { computed, ref } from 'vue'
import { trustLinkHost } from '../../utils/linkTrust'
import { openExternalUrl } from '../../utils/openExternalUrl'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ url: string }>()
const emit = defineEmits<{ close: [] }>()

const target = computed(() => new URL(props.url))
/** The address in three parts, to make the host stand out. */
const parts = computed(() => {
  const start = props.url.indexOf(target.value.host, target.value.protocol.length)
  return [props.url.slice(0, start), target.value.host, props.url.slice(start + target.value.host.length)]
})
const trust = ref(false)

const open = () => {
  if (trust.value) trustLinkHost(target.value.host)
  void openExternalUrl(props.url)
  emit('close')
}
</script>

<template>
  <DialogFrame title="Open this link?" description="The text of the link does not say where it goes. It opens this address:" @close="emit('close')">
    <p class="max-h-40 overflow-y-auto break-all rounded-lg border border-white/5 bg-zinc-900 p-3 text-sm text-zinc-400" data-no-twemoji>{{ parts[0] }}<strong class="text-white">{{ parts[1] }}</strong>{{ parts[2] }}</p>
    <label class="mt-4 flex cursor-pointer items-center gap-3 text-sm text-zinc-300">
      <input v-model="trust" type="checkbox" class="h-4 w-4 shrink-0 accent-indigo-500" />
      <span class="min-w-0 break-words">Do not ask again for {{ target.host }}</span>
    </label>
    <template #actions>
      <button type="button" class="px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Cancel</button>
      <button type="button" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500" @click="open">Open link</button>
    </template>
  </DialogFrame>
</template>
