<script setup lang="ts">
import { AtSign, Hash, SquareSlash, Users } from 'lucide-vue-next'
import { ref, watch } from 'vue'
import type { SuggestionCandidate } from '../../utils/composerSuggestions'
import AppAvatar from '../common/AppAvatar.vue'

defineProps<{ id: string; suggestions: SuggestionCandidate[] }>()
const active = defineModel<number>('active', { required: true })
const emit = defineEmits<{ pick: [suggestion: SuggestionCandidate] }>()

const list = ref<HTMLElement | null>(null)
watch(active, (index) => list.value?.children[index]?.scrollIntoView({ block: 'nearest' }), { flush: 'post' })

const icons = { role: Users, channel: Hash, everyone: AtSign, command: SquareSlash }
</script>

<template>
  <!-- Pressing must not take the focus from the text, or the keyboard of a phone closes. -->
  <ul
    :id="id"
    ref="list"
    role="listbox"
    aria-label="Suggestions"
    class="custom-scrollbar absolute left-0 z-30 max-h-[min(20rem,45vh)] w-full min-w-56 max-w-md overflow-y-auto rounded-xl border border-white/10 bg-zinc-900 p-1 shadow-2xl"
    @mousedown.prevent
  >
    <li
      v-for="(suggestion, index) in suggestions"
      :id="`${id}-${index}`"
      :key="suggestion.key"
      role="option"
      :aria-selected="index === active"
      class="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm phone:py-2.5"
      :class="index === active ? 'bg-indigo-500/20 text-white' : 'text-zinc-300'"
      @mousemove="active = index"
      @click="emit('pick', suggestion)"
    >
      <AppAvatar
        v-if="suggestion.kind === 'user'"
        :src="suggestion.avatarUrl"
        :fallback="suggestion.name"
        wrapper-class="h-6 w-6 shrink-0 rounded-full bg-indigo-500/20 text-indigo-200 flex items-center justify-center text-[10px] font-bold overflow-hidden"
        image-class="h-full w-full object-cover"
        :class="suggestion.online ? '' : 'opacity-50'"
      />
      <img v-else-if="suggestion.imageUrl" :src="suggestion.imageUrl" alt="" class="h-6 w-6 shrink-0 object-contain" />
      <span v-else-if="suggestion.kind === 'emoji'" class="grid h-6 w-6 shrink-0 place-items-center text-lg leading-none">{{ suggestion.insert }}</span>
      <component :is="icons[suggestion.kind]" v-else class="mx-1 h-4 w-4 shrink-0 text-zinc-500" />
      <span class="min-w-0 truncate font-medium" :class="{ 'role-color': suggestion.color }" :style="suggestion.color ? { color: suggestion.color } : undefined">{{ suggestion.name }}</span>
      <span v-if="suggestion.detail" class="ml-auto max-w-[50%] shrink-0 truncate text-xs text-zinc-500">{{ suggestion.detail }}</span>
    </li>
  </ul>
</template>
