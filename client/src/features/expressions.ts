import { defineAsyncComponent } from 'vue'
import { useExpressionsStore } from '../stores/expressions'
import { useSoundboardStore } from '../stores/soundboard'
import { addMessageBlock } from '../ui/messageBlocks'

/** Custom emoji, stickers and sounds. */
export const startExpressions = () => {
  useExpressionsStore()
  useSoundboardStore()
  addMessageBlock({
    id: 'sticker',
    order: 50,
    shows: ({ sticker }) => !!sticker,
    component: defineAsyncComponent(() => import('../components/chat/MessageSticker.vue'))
  })
}
