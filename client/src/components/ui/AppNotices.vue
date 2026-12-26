<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { closeNotice, notices, type Notice } from '../../ui/notices'

const box = ref<HTMLElement | null>(null)

// Showing it again puts it above a dialog that was opened since.
const show = async () => {
  await nextTick()
  if (box.value?.matches(':popover-open')) box.value.hidePopover()
  if (notices.length) box.value?.showPopover()
}
const act = ({ id, action }: Notice) => {
  closeNotice(id)
  void action?.run()
}
onMounted(show)
watch(() => notices.at(-1)?.id, show)
</script>

<template>
  <div ref="box" popover="manual" class="notices pointer-events-none fixed inset-x-0 bottom-auto top-4 m-0 mx-auto w-[min(24rem,calc(100vw-2rem))] space-y-2 overflow-visible bg-transparent p-0" role="status" aria-live="polite">
    <div v-for="notice in notices" :key="notice.id" class="pointer-events-auto flex items-start gap-3 rounded-xl border border-white/10 bg-zinc-900 px-4 py-3 text-sm font-medium text-zinc-100 shadow-2xl">
      <span class="min-w-0 flex-1 break-words">{{ notice.text }}</span>
      <button v-if="notice.action" type="button" class="-my-1 shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-white transition-colors hover:bg-indigo-500 phone:py-2.5" @click="act(notice)">{{ notice.action.label }}</button>
      <button type="button" class="-m-1 shrink-0 rounded-lg p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white" aria-label="Close" @click="closeNotice(notice.id)"><X class="h-4 w-4" /></button>
    </div>
  </div>
</template>

<style scoped>
.notices { padding-top: env(safe-area-inset-top); }
</style>
