<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useChatStore } from '../../stores/chat'
import { channelSettingsSections, type ChannelSettingsTarget } from '../settings/channelSections'
import type { ServerPermission } from '../../utils/serverPermissions'
import DialogFrame from '../ui/DialogFrame.vue'

const props = withDefaults(defineProps<{ target: ChannelSettingsTarget; section?: string }>(), { section: 'overview' })
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const channel = computed(() => props.target.type === 'channel' ? chat.channels.find(({ id }) => id === props.target.id) ?? null : null)
const category = computed(() => props.target.type === 'category' ? chat.categories.find(({ id }) => id === props.target.id) ?? null : null)
const may = (permission: ServerPermission) => props.target.type === 'channel'
  ? !!channel.value && chat.canInChannel(props.target.id, permission)
  : !!category.value && chat.canInCategory(props.target.id, permission)
const sections = computed(() => channelSettingsSections.filter(({ applies, permission }) =>
  (applies?.(channel.value) ?? true) && may(permission ?? 'manage_channels')))
const allowed = computed(() => sections.value.length > 0)
const selected = ref(props.section)
const current = computed(() => sections.value.find((entry) => entry.id === selected.value) ?? sections.value[0])
const dirty = reactive<Record<string, boolean>>({})
// One handler per page, because pages in the background can report changes too.
const dirtyHandlers = Object.fromEntries(channelSettingsSections.map(({ id }) => [id, (value: boolean) => { dirty[id] = value }]))

const close = () => {
  if (Object.values(dirty).some(Boolean) && !confirm('Close without saving your changes?')) return
  emit('close')
}
// Somebody else deleted it or took the right away, or the app left the server.
watch(allowed, (still) => { if (!still) emit('close') }, { immediate: true })
</script>

<template>
  <DialogFrame :title="category ? `Category ${category.name}` : `${channel?.type === 'text' ? '#' : ''}${channel?.name ?? ''}`" width="w-[60rem]" @close="close">
    <div class="min-h-[min(34rem,60vh)]">
      <nav class="mb-5 flex gap-1 overflow-x-auto border-b border-white/5 pb-2" aria-label="Settings">
        <button
          v-for="entry in sections"
          :key="entry.id"
          type="button"
          class="shrink-0 rounded-lg px-3 py-2 text-sm font-medium transition-colors touch:min-h-11"
          :class="current?.id === entry.id ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
          :aria-current="current?.id === entry.id ? 'page' : undefined"
          @click="selected = entry.id"
        >{{ entry.label }}<span v-if="dirty[entry.id]" class="ml-1.5 text-amber-300" title="Unsaved changes" aria-label="with unsaved changes">•</span></button>
      </nav>
      <KeepAlive v-if="current">
        <component :is="current.component" :key="current.id" :target="target" @dirty="dirtyHandlers[current.id]" />
      </KeepAlive>
    </div>
    <template #actions>
      <button type="button" class="px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="close">Close</button>
    </template>
  </DialogFrame>
</template>
