<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { useChatStore } from '../../../stores/chat'
import { serverSettingsSection } from '../../../ui/settings'
import { provideServerSettingsForm } from '../../settings/server/serverSettingsForm'
import { serverSettingsGroups, serverSettingsSections } from '../../settings/serverSections'

const chatStore = useChatStore()
const { hasUnsavedChanges, saveDisabled, saveLabel, saveMessage, saveError, save } = provideServerSettingsForm()

const allowedSections = computed(() => serverSettingsSections.filter((entry) => entry.allowed(chatStore)))
const section = computed(() => allowedSections.value.find((entry) => entry.id === serverSettingsSection.value) ?? allowedSections.value[0])
const collapsedGroups = ref<string[]>([])
const groups = computed(() => serverSettingsGroups
  .map((group) => ({ ...group, expanded: !collapsedGroups.value.includes(group.id), items: allowedSections.value.filter((entry) => entry.group === group.id) }))
  .filter((group) => group.items.length > 0))

const select = (id: string) => { serverSettingsSection.value = id }
const close = () => { serverSettingsSection.value = null }
const toggleGroup = (id: string) => {
  collapsedGroups.value = collapsedGroups.value.includes(id) ? collapsedGroups.value.filter((entry) => entry !== id) : [...collapsedGroups.value, id]
}

// Nothing is left to manage after losing the last right, or after leaving the server.
watch([section, () => chatStore.server?.id], ([current, serverId]) => { if (!current || !serverId) close() })
</script>

<template>
  <div class="fixed inset-0 z-50 bg-black/80 backdrop-blur-[2px] p-2 sm:p-4 flex items-center justify-center phone-sheet">
    <div class="bg-zinc-950 border border-white/5 w-full h-full sm:h-[95vh] phone:h-full max-w-[1400px] mx-auto rounded-2xl phone:rounded-none phone:border-0 shadow-2xl overflow-hidden flex flex-col md:flex-row phone:flex-col">
      <div class="contents phone:flex phone:shrink-0 phone:items-center phone:gap-1 phone:border-b phone:border-white/5 phone:bg-zinc-900 phone:pr-2">
        <aside class="w-full md:w-72 md:min-w-72 phone:w-auto phone:min-w-0 phone:flex-1 bg-zinc-900 border-b md:border-b-0 md:border-r phone:border-0 border-white/5 p-4 phone:p-2 overflow-y-auto phone:overflow-x-auto phone:[scrollbar-width:none] custom-scrollbar flex flex-col gap-1">
          <nav class="space-y-3 phone:flex phone:gap-1 phone:space-y-0">
            <div v-for="group in groups" :key="group.id" class="space-y-1 phone:shrink-0">
              <button
                type="button"
                class="phone:hidden w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-bold text-zinc-400 uppercase tracking-wider hover:text-zinc-200 transition-colors"
                :aria-expanded="group.expanded"
                @click="toggleGroup(group.id)"
              >
                <span>{{ group.label }}</span>
                <span class="text-[10px]">{{ group.expanded ? '▼' : '▶' }}</span>
              </button>

              <div v-if="group.expanded" class="space-y-0.5 mt-1 phone:m-0 phone:flex phone:gap-1 phone:space-y-0">
                <button
                  v-for="item in group.items"
                  :key="item.id"
                  type="button"
                  class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200"
                  :class="section?.id === item.id ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
                  @click="select(item.id)"
                >{{ item.label }}</button>
              </div>
            </div>
          </nav>
        </aside>
        <button type="button" class="hidden phone:grid h-11 w-11 shrink-0 place-items-center rounded-xl text-zinc-300 hover:bg-zinc-800" aria-label="Close server settings" @click="close"><X class="h-5 w-5" /></button>
      </div>

      <div v-if="section" class="flex-1 flex flex-col min-w-0 min-h-0 bg-zinc-950/50 relative">
        <div class="phone:hidden absolute top-6 right-6 z-10">
          <button type="button" class="w-8 h-8 flex items-center justify-center rounded-full border border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-white hover:border-zinc-700 transition-all duration-200" aria-label="Close server settings" @click="close"><X class="h-4 w-4" /></button>
        </div>

        <div class="px-8 pt-8 pb-4 pr-16 phone:px-4 phone:pt-4 phone:pb-2">
          <h3 class="text-2xl font-bold text-white tracking-tight">{{ section.title }}</h3>
        </div>

        <div class="flex-1 overflow-y-auto custom-scrollbar px-8 phone:px-4 py-2">
          <component :is="section.component" :key="section.id" />
        </div>

        <div v-if="section.sharedForm" class="px-8 py-5 phone:px-4 phone:py-3 border-t border-white/5 bg-zinc-950/80 backdrop-blur-xs">
          <p v-if="hasUnsavedChanges" class="mb-3 rounded-sm border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">You have unsaved server settings changes.</p>
          <p v-if="saveError" class="mb-3 text-sm text-rose-300" role="alert">{{ saveError }}</p>
          <p v-else-if="saveMessage" class="mb-3 text-sm text-emerald-300" role="status">{{ saveMessage }}</p>
          <div class="flex justify-end gap-3">
            <button type="button" class="text-zinc-400 hover:text-white text-sm font-medium px-4 py-2 transition-colors" @click="close">Cancel</button>
            <button
              type="button"
              class="bg-indigo-600 hover:bg-indigo-500 disabled:bg-zinc-700 disabled:text-zinc-300 text-white px-6 py-2 rounded-lg text-sm font-medium transition-colors duration-200 shadow-xs"
              :disabled="saveDisabled"
              @click="save"
            >{{ saveLabel }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
