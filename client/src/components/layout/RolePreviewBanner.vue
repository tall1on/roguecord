<script setup lang="ts">
import { computed } from 'vue'
import { Eye } from 'lucide-vue-next'
import { useRolePreviewStore } from '../../stores/rolePreview'
import { openRolePreview } from '../../ui/channelDialogs'

const preview = useRolePreviewStore()
const names = computed(() => preview.chosen.map((role) => role.name).join(', ') || 'a member without roles')
const buttonClass = 'shrink-0 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors touch:min-h-11'
</script>

<template>
  <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-300/40 bg-amber-400 px-4 py-1.5 text-zinc-950 phone:px-3" role="status">
    <Eye class="h-4 w-4 shrink-0" />
    <p class="min-w-0 flex-1 truncate text-sm font-medium" :title="names"><span class="phone:hidden">You see the server as </span><span class="hidden phone:inline">Viewing as </span><strong>{{ names }}</strong></p>
    <button type="button" :class="buttonClass" class="hover:bg-black/10" @click="openRolePreview">Roles <span class="phone:hidden">and rights</span></button>
    <button type="button" :class="buttonClass" class="bg-zinc-950 text-white hover:bg-zinc-800" @click="preview.leave">Leave</button>
  </div>
</template>
