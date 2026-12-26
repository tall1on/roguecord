<script setup lang="ts">
import CopyField from '../../common/CopyField.vue'

/** Something the server only tells once. */
defineProps<{ label: string; value: string }>()
defineSlots<{ default(): unknown }>()
</script>

<template>
  <div class="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4" role="status">
    <CopyField :label="label" :value="value" />
    <p class="mt-2 text-sm text-emerald-300">Copy it now. It is only shown this once.</p>
    <p class="mt-1 text-sm text-zinc-400"><slot /></p>
  </div>
</template>
