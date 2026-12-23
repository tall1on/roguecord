<script setup lang="ts">
import { ArrowLeft } from 'lucide-vue-next'
import { usePhonePane } from '../../composables/usePhonePane'

withDefaults(defineProps<{ label?: string }>(), { label: 'Back to channels' })
const { isPhone, closeContent } = usePhonePane()
</script>

<template>
  <button v-if="isPhone" type="button" class="-ml-2 grid h-11 w-11 shrink-0 place-items-center rounded-xl text-zinc-300 hover:bg-zinc-800 hover:text-white" :aria-label="label" @click="closeContent">
    <ArrowLeft class="h-5 w-5" />
  </button>
</template>
