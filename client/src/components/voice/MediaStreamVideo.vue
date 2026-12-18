<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{ stream: MediaStream | null }>()
const videoElement = ref<HTMLVideoElement | null>(null)

const syncStream = () => {
  const element = videoElement.value
  if (!element) return
  if (element.srcObject !== props.stream) element.srcObject = props.stream
  if (props.stream) void element.play().catch(() => {})
}

watch(() => props.stream, syncStream, { flush: 'post' })
onMounted(syncStream)
onBeforeUnmount(() => {
  if (videoElement.value) videoElement.value.srcObject = null
})
</script>

<template>
  <video ref="videoElement" autoplay muted playsinline class="pointer-events-none"></video>
</template>
