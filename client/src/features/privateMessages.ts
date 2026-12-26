import { Copy, Download, Pencil, Reply, Trash2 } from 'lucide-vue-next'
import { defineAsyncComponent } from 'vue'
import { useChatStore } from '../stores/chat'
import { openDialog } from '../ui/dialogs'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { notify } from '../ui/notices'
import { editedLetter, letterReplies } from '../ui/privateMessages'
import { letterKey, threadKey } from '../utils/inboxTypes'

const LetterReactions = defineAsyncComponent(() => import('../components/inbox/LetterReactions.vue'))
const DeleteLetterDialog = defineAsyncComponent(() => import('../components/inbox/DeleteLetterDialog.vue'))

export const startPrivateMessages = () => {
  const chat = useChatStore()
  const { inbox } = chat

  addMenuSection('letter', {
    id: 'reactions',
    order: 100,
    items: ({ letter }) => letter.deleted || letter.imported ? [] : [{ id: 'react', label: 'React', component: LetterReactions }]
  })
  addMenuSection('letter', {
    id: 'actions',
    order: 200,
    items: ({ letter }): MenuItem[] => {
      const key = letterKey(letter)
      const current = inbox.letters.get(key)
      if (!current || current.deleted) return []
      const isOwn = current.sender === chat.identityInfo?.fingerprint && !current.imported
      const thread = threadKey(current.members)
      const file = inbox.files.opened.get(key)
      return [
        ...(current.imported || current.call ? [] : [{ id: 'reply', label: 'Reply', icon: Reply, run: () => letterReplies.set(thread, { sender: current.sender, id: current.id }) }]),
        ...(isOwn && !current.call ? [{ id: 'edit', label: 'Edit', icon: Pencil, run: () => { editedLetter.value = key } }] : []),
        ...(current.text ? [{
          id: 'copy', label: 'Copy text', icon: Copy,
          run: () => navigator.clipboard.writeText(current.text).catch(() => notify('The text could not be copied.'))
        }] : []),
        ...(current.file && file?.url ? [{
          id: 'save', label: 'Save file', icon: Download,
          run: async () => (await import('../utils/saveFile')).saveFile(file.url!, current.file!.name)
        }] : []),
        ...(isOwn ? [{ id: 'delete', label: 'Delete for everybody', icon: Trash2, danger: true, run: () => openDialog(DeleteLetterDialog, { letter: current }) }] : [])
      ]
    }
  })
}
