<script setup lang="ts">
import { ref } from 'vue'
import { ImagePlus, X } from 'lucide-vue-next'
import { imageBlobToDataUrl } from '../../../utils/imageWorkerClient'
import AppAvatar from '../../common/AppAvatar.vue'

/** A small round picture. The model is its address or data, or null for none. */
const picture = defineModel<string | null>({ required: true })
defineProps<{ name: string }>()
const emit = defineEmits<{ problem: [text: string] }>()

const MAX_SIDE = 256
const input = ref<HTMLInputElement | null>(null)

const choose = async (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file) return
  if (!/^image\/(png|jpeg|gif)$/.test(file.type)) return emit('problem', 'Choose a PNG, JPG or GIF.')
  try {
    // GIFs keep their size, because they can be animated.
    picture.value = await imageBlobToDataUrl(file, { maxSide: MAX_SIDE })
    emit('problem', '')
  } catch {
    emit('problem', 'This picture could not be read.')
  }
}
</script>

<template>
  <div class="relative h-14 w-14 shrink-0">
    <button type="button" class="group relative h-14 w-14 overflow-hidden rounded-full focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:outline-hidden" :aria-label="picture ? 'Change picture' : 'Choose picture'" @click="input?.click()">
      <AppAvatar v-if="picture" :src="picture" :fallback="name" alt="" wrapper-class="flex h-full w-full items-center justify-center rounded-full bg-indigo-500/20 text-sm font-bold text-indigo-200" image-class="h-full w-full object-cover" />
      <span v-else class="grid h-full w-full place-items-center rounded-full border border-dashed border-zinc-600 bg-zinc-900 text-zinc-400 group-hover:border-zinc-400 group-hover:text-white"><ImagePlus class="h-5 w-5" /></span>
    </button>
    <button v-if="picture" type="button" class="absolute -right-1 -top-1 grid h-5 w-5 place-items-center rounded-full border border-zinc-700 bg-zinc-800 text-zinc-300 hover:text-white touch:h-7 touch:w-7" aria-label="Remove picture" @click="picture = null"><X class="h-3 w-3" /></button>
    <input ref="input" type="file" accept="image/png,image/jpeg,image/gif" class="hidden" @change="choose" />
  </div>
</template>
