<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { useWebRtcStore } from '../../../stores/webrtc'
import { userSettingsSection } from '../../../ui/settings'
import { userSettingsSections } from '../../settings/userSections'

const sections = computed(() => userSettingsSections.filter((entry) => entry.shown?.() ?? true))
const section = computed(() => sections.value.find((entry) => entry.id === userSettingsSection.value) ?? sections.value[0]!)
const select = (id: string) => { userSettingsSection.value = id }
const close = () => { userSettingsSection.value = null }

void useWebRtcStore().refreshAudioDevices()

// Phones scroll the sections sideways, where the open one may start out of view.
const sectionTabs = ref<HTMLElement | null>(null)
watch([sectionTabs, section], ([tabs]) => {
  tabs?.querySelector('.bg-zinc-800')?.scrollIntoView({ block: 'nearest', inline: 'center' })
}, { flush: 'post' })
</script>

<template>
  <div class="fixed inset-0 z-50 bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-4 phone-sheet">
    <div class="w-full max-w-5xl h-[min(760px,94vh)] phone:h-full bg-zinc-950 border border-white/5 phone:border-0 rounded-2xl phone:rounded-none shadow-2xl overflow-hidden flex phone:flex-col">
      <div class="contents phone:flex phone:shrink-0 phone:items-center phone:gap-1 phone:border-b phone:border-white/5 phone:bg-zinc-900 phone:pr-2">
        <aside ref="sectionTabs" class="w-64 bg-zinc-900 border-r border-white/5 p-3 phone:p-2 flex flex-col phone:flex-row gap-1 overflow-y-auto custom-scrollbar phone:w-auto phone:min-w-0 phone:flex-1 phone:border-r-0 phone:overflow-x-auto phone:[scrollbar-width:none]">
          <div class="phone:hidden px-3 py-2 text-xs font-bold text-zinc-400 uppercase tracking-widest mb-1">User Settings</div>
          <template v-for="entry in sections" :key="entry.id">
            <div v-if="entry.divided" class="phone:hidden my-2 border-t border-white/5"></div>
            <button
              type="button"
              class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200"
              :class="section.id === entry.id ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
              @click="select(entry.id)"
            >{{ entry.label }}</button>
          </template>
        </aside>
        <button type="button" class="hidden phone:grid h-11 w-11 shrink-0 place-items-center rounded-xl text-zinc-300 hover:bg-zinc-800" aria-label="Close settings" @click="close"><X class="h-5 w-5" /></button>
      </div>

      <section class="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-8 phone:p-4 bg-zinc-950/50 relative">
        <button
          type="button"
          class="phone:hidden absolute top-6 right-6 w-8 h-8 flex items-center justify-center rounded-full border border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-white hover:border-zinc-700 transition-all duration-200"
          aria-label="Close settings"
          @click="close"
        ><X class="h-4 w-4" /></button>

        <div class="mb-8 pr-12 phone:mb-5 phone:pr-0">
          <h2 class="text-2xl font-bold text-white tracking-tight">{{ section.title }}</h2>
          <p class="text-sm text-zinc-400 mt-2">{{ section.description }}</p>
        </div>

        <!-- Kept alive so that switching sections does not lose what was typed. -->
        <KeepAlive><component :is="section.component" :key="section.id" /></KeepAlive>
      </section>
    </div>
  </div>
</template>
