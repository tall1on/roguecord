<script setup lang="ts">
import { ArrowLeft } from 'lucide-vue-next'

/** A list with details beside it. Phones show one of them at a time. */
defineProps<{
  /** Whether a phone shows the details. */
  open: boolean
  backLabel: string
}>()
const emit = defineEmits<{ back: [] }>()
defineSlots<{ list(): unknown; default(): unknown }>()
</script>

<template>
  <div class="grid gap-5 md:grid-cols-[14rem_minmax(0,1fr)] phone:grid-cols-1">
    <div class="min-w-0" :class="open ? 'phone:hidden' : ''"><slot name="list" /></div>
    <div class="min-w-0" :class="open ? '' : 'phone:hidden'">
      <button type="button" class="mb-3 hidden min-h-11 items-center gap-2 rounded-lg pr-3 text-sm font-medium text-zinc-300 hover:text-white phone:flex" @click="emit('back')">
        <ArrowLeft class="h-4 w-4" />{{ backLabel }}
      </button>
      <slot />
    </div>
  </div>
</template>
