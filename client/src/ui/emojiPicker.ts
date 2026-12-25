import { defineAsyncComponent } from 'vue'
import type { Expression } from '../utils/expressions'
import { openDialog } from './dialogs'

const EmojiPickerDialog = defineAsyncComponent(() => import('../components/dialogs/EmojiPickerDialog.vue'))

type Options = {
  title: string
  /** Also offers the custom emoji of the open server. */
  withCustom?: boolean
  /** Offers to choose none. */
  clearLabel?: string
  onSelect: (emoji: { i: string; custom?: Expression }) => void
  onClear?: () => void
}

export const openEmojiPicker = (options: Options) => openDialog(EmojiPickerDialog, options)
