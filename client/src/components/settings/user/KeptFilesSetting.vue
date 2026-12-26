<script setup lang="ts">
import { useChatStore } from '../../../stores/chat'
import { keptFilesLimit } from '../../../stores/inboxFiles'
import { formatFileSize } from '../../../utils/fileSize'

const { inbox } = useChatStore()
const sizes = [0, 100, 500, 2000]
</script>

<template>
  <div class="rounded-xl border border-white/5 bg-zinc-900 p-5 shadow-xs">
    <label class="flex flex-wrap items-center justify-between gap-3 text-sm font-medium text-zinc-200">Keep files of private messages on this device
      <select v-model.number="keptFilesLimit" class="rounded-lg border border-white/10 bg-zinc-950 p-2.5 text-sm text-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50">
        <option v-for="size in sizes" :key="size" :value="size">{{ size ? `Up to ${formatFileSize(size * 1024 * 1024)}` : 'Do not keep files' }}</option>
      </select>
    </label>
    <p class="mt-1 text-xs text-zinc-500">When it is full, the oldest are removed. Servers only have files for a limited time, so save what you want to keep. {{ formatFileSize(inbox.files.usedSpace) }} used.</p>
  </div>
</template>
