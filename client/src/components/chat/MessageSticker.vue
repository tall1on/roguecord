<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Sticker } from 'lucide-vue-next'
import type { Message } from '../../stores/chat'
import { useExpressionsStore } from '../../stores/expressions'

const props = defineProps<{ message: Message }>()

const expressions = useExpressionsStore()
const sticker = computed(() => props.message.sticker && expressions.get('sticker', props.message.sticker.id))
const failed = ref(false)
watch(() => sticker.value?.url, () => { failed.value = false })
</script>

<template>
  <img
    v-if="sticker && !failed"
    :src="sticker.url"
    :alt="`Sticker: ${sticker.name}`"
    :title="sticker.name"
    draggable="false"
    class="mt-1 h-40 w-40 object-contain object-left"
    @error="failed = true"
  />
  <p v-else class="mt-1 inline-flex max-w-full items-center gap-2 rounded-lg border border-white/5 bg-zinc-900/50 px-3 py-2 text-sm text-zinc-400">
    <Sticker class="h-4 w-4 shrink-0" />
    <span class="min-w-0 truncate">Sticker: {{ message.sticker?.name }}</span>
  </p>
</template>
