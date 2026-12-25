<script setup lang="ts">
defineProps<{ label: string; description?: string }>()
const model = defineModel<boolean>({ required: true })

// A change that was refused must not leave the box ticked.
const change = (event: Event) => {
  const input = event.target as HTMLInputElement
  const wanted = input.checked
  input.checked = model.value
  model.value = wanted
}
</script>

<template>
  <label class="flex cursor-pointer items-center justify-between gap-4">
    <span>
      <span class="block text-sm font-medium text-zinc-200">{{ label }}</span>
      <span v-if="description" class="mt-1 block text-xs text-zinc-500">{{ description }}</span>
    </span>
    <span class="relative inline-flex shrink-0">
      <input type="checkbox" role="switch" :checked="model" class="peer sr-only" @change="change" />
      <span class="h-6 w-11 rounded-full bg-zinc-700 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-transform after:content-[''] peer-checked:bg-indigo-500 peer-checked:after:translate-x-5 peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-400"></span>
    </span>
  </label>
</template>
