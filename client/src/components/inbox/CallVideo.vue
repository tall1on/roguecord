<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'

const props = defineProps<{ stream: MediaStream; label: string }>()
const video = ref<HTMLVideoElement>()
const show = () => { if (video.value) video.value.srcObject = props.stream }
onMounted(show)
watch(() => props.stream, show)
</script>

<template>
  <!-- Sound is played on its own, so that it goes on when no picture is shown. -->
  <video ref="video" class="bg-black object-contain" :aria-label="label" autoplay playsinline muted></video>
</template>
