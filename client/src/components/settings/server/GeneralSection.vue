<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { useServerSettingsForm } from './serverSettingsForm'

const chatStore = useChatStore()
const { form, iconPreviewUrl, iconError, selectIcon, removeIcon } = useServerSettingsForm()
const canRemoveIcon = computed(() => Boolean(iconPreviewUrl.value || chatStore.server?.iconPath))
const textChannels = computed(() => chatStore.activeServerChannels.filter((c) => c.type === 'text'))
const iconFileInput = ref<HTMLInputElement | null>(null)

const openIconPicker = () => {
  iconFileInput.value?.click()
}

const onIconInputChange = (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) {
    return
  }
  void selectIcon(file)
  target.value = ''
}
</script>

<template>
  <div class="space-y-6 max-w-3xl">
    <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
      <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Server Icon</label>
      <div class="flex items-center gap-4">
        <div class="w-16 h-16 rounded-2xl bg-zinc-950 border border-white/10 overflow-hidden flex items-center justify-center text-white font-bold text-xl">
          <img v-if="iconPreviewUrl" :src="iconPreviewUrl" alt="Server icon preview" class="w-full h-full object-cover" />
          <span v-else>{{ (form.title || chatStore.server?.title || chatStore.server?.name || 'S').charAt(0).toUpperCase() }}</span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <input
            ref="iconFileInput"
            type="file"
            accept="image/*"
            class="hidden"
            @change="onIconInputChange"
          />
          <button
            type="button"
            class="bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-colors"
            @click="openIconPicker"
          >
            Upload Icon
          </button>
          <button
            type="button"
            class="bg-zinc-700 hover:bg-zinc-600 text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            :disabled="!canRemoveIcon"
            @click="removeIcon"
          >
            Remove
          </button>
        </div>
      </div>
      <p class="text-zinc-500 text-xs mt-2">Upload a square image for best results. PNG, JPG, and WEBP are supported.</p>
      <p v-if="iconError" class="text-rose-300 text-xs mt-2">{{ iconError }}</p>
    </div>

    <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
      <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Server Title</label>
      <input
        v-model="form.title"
        type="text"
        class="w-full bg-zinc-950 text-white p-2.5 rounded-lg border border-white/10 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all font-medium"
        placeholder="My Server"
      />
      <p class="text-zinc-500 text-xs mt-2">This title is shown across the UI for this server.</p>
    </div>

    <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-5">
      <div>
        <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Rules or guidelines channel</label>
        <div class="relative">
          <select
            v-model="form.rulesChannelId"
            class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all"
          >
            <option value="">None</option>
            <option
              v-for="channel in textChannels"
              :key="channel.id"
              :value="channel.id"
            >
              # {{ channel.name }}
            </option>
          </select>
          <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
            <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
          </div>
        </div>
        <p class="text-zinc-500 text-xs mt-2">Select a channel where members can read the server rules.</p>
      </div>

      <div class="pt-5 border-t border-white/5">
        <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Welcome Channel</label>
        <div class="relative">
          <select
            v-model="form.welcomeChannelId"
            class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all"
          >
            <option value="">None</option>
            <option
              v-for="channel in textChannels"
              :key="channel.id"
              :value="channel.id"
            >
              # {{ channel.name }}
            </option>
          </select>
          <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
            <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
          </div>
        </div>
        <p class="text-zinc-500 text-xs mt-2">Select a channel where new members will be welcomed.</p>
      </div>
    </div>
  </div>
</template>
