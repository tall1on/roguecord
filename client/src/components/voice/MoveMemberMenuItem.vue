<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRightLeft, ChevronDown, Volume2 } from 'lucide-vue-next'
import { useVoiceControlStore } from '../../stores/voiceControl'
import type { MenuTargets } from '../../ui/menus'

const props = defineProps<{ target: MenuTargets['member'] }>()
const emit = defineEmits<{ close: [] }>()
const control = useVoiceControlStore()
const open = ref(false)
const channels = computed(() => props.target.channelId ? control.moveTargets(props.target.channelId) : [])
const move = (channelId: string) => {
  emit('close')
  if (props.target.channelId) void control.moveMember(props.target.channelId, props.target.user.id, channelId)
}
const itemClass = 'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-medium text-zinc-300 transition-colors hover:bg-zinc-900 hover:text-white'
</script>

<template>
  <button type="button" role="menuitem" :class="itemClass" :aria-expanded="open" @click="open = !open">
    <ArrowRightLeft class="h-4 w-4 shrink-0" /><span class="flex-1">Move to</span>
    <ChevronDown class="h-4 w-4 shrink-0 transition-transform" :class="open ? 'rotate-180' : ''" />
  </button>
  <div v-if="open" class="custom-scrollbar max-h-56 overflow-y-auto pl-4">
    <button v-for="channel in channels" :key="channel.id" type="button" role="menuitem" :class="itemClass" @click="move(channel.id)">
      <Volume2 class="h-4 w-4 shrink-0 text-zinc-500" /><span class="truncate">{{ channel.name }}</span>
    </button>
  </div>
</template>
