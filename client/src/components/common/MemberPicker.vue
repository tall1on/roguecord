<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { X } from 'lucide-vue-next'
import { useChatStore, type User } from '../../stores/chat'
import AppAvatar from './AppAvatar.vue'

const MAX_SUGGESTIONS = 8

/** The id of the member, or null for nobody. */
const model = defineModel<string | null>({ required: true })
defineProps<{ label: string; placeholder?: string }>()

const chatStore = useChatStore()
const listId = useId()
const text = ref('')
const open = ref(false)
const active = ref(0)
const chosen = computed(() => model.value ? chatStore.users.find((user) => user.id === model.value) : undefined)
const suggestions = computed(() => {
  if (!open.value) return []
  const wanted = text.value.trim().toLowerCase()
  const matches: { user: User; at: number }[] = []
  for (const user of chatStore.users) {
    const at = user.username.toLowerCase().indexOf(wanted)
    if (at >= 0) matches.push({ user, at })
  }
  return matches.sort((a, b) => a.at - b.at || a.user.username.localeCompare(b.user.username)).slice(0, MAX_SUGGESTIONS).map(({ user }) => user)
})

const choose = (user: User | undefined) => {
  if (!user) return
  model.value = user.id
  text.value = ''
  open.value = false
}
const move = (step: number) => {
  open.value = true
  active.value = (active.value + step + suggestions.value.length) % Math.max(1, suggestions.value.length)
}
const onEscape = (event: KeyboardEvent) => {
  if (!open.value) return
  event.stopPropagation()
  event.preventDefault()
  open.value = false
}
</script>

<template>
  <div class="relative">
    <div v-if="model" class="flex items-center gap-2 rounded-lg border border-white/5 bg-zinc-900 py-1.5 pl-2.5 pr-1 text-sm text-zinc-200">
      <span class="min-w-0 flex-1 truncate">{{ chosen?.username ?? 'Unknown member' }}</span>
      <button type="button" class="grid h-6 w-6 place-items-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-white phone:h-9 phone:w-9" :aria-label="`Remove ${label.toLowerCase()}`" @click="model = null"><X class="h-3.5 w-3.5" /></button>
    </div>
    <input
      v-else
      v-model="text"
      type="text"
      role="combobox"
      autocomplete="off"
      class="w-full rounded-lg border border-white/5 bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-200 outline-hidden placeholder:text-zinc-500 focus:ring-1 focus:ring-indigo-500 phone:py-2.5"
      :placeholder="placeholder ?? 'Anybody'"
      :aria-label="label"
      :aria-expanded="open && suggestions.length > 0"
      :aria-controls="listId"
      :aria-activedescendant="open && suggestions[active] ? `${listId}-${active}` : undefined"
      @focus="open = true"
      @input="open = true; active = 0"
      @blur="open = false"
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
      @keydown.enter.prevent="choose(suggestions[active])"
      @keydown.esc="onEscape"
    />
    <ul v-if="suggestions.length" :id="listId" role="listbox" :aria-label="label" class="custom-scrollbar absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-lg border border-white/10 bg-zinc-950 p-1 shadow-2xl">
      <li
        v-for="(user, index) in suggestions"
        :id="`${listId}-${index}`"
        :key="user.id"
        role="option"
        :aria-selected="index === active"
        class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-zinc-300 phone:py-2.5"
        :class="index === active ? 'bg-zinc-800 text-white' : 'hover:bg-zinc-900'"
        @pointerdown.prevent
        @click="choose(user)"
      >
        <AppAvatar :src="user.avatar_url" :fallback="user.username" wrapper-class="w-5 h-5 text-[9px] rounded-full bg-indigo-500/20 text-indigo-200 shrink-0 flex items-center justify-center font-bold" image-class="w-full h-full object-cover rounded-full" />
        <span class="truncate">{{ user.username }}</span>
      </li>
    </ul>
  </div>
</template>
