import { useChatStore } from '../stores/chat'
import { useComposerStore } from '../stores/composer'
import { useMessageTextStore } from '../stores/messageText'
import { onServerEvent, onServerReset } from '../stores/serverEvents'
import { putBack } from '../utils/automodRules'

/** Gives messages back that a rule of the server stopped, so that nobody has to write them again. */
export const startAutomod = () => {
  const chat = useChatStore()
  const composer = useComposerStore()
  const messageText = useMessageTextStore()
  /** What is in the field of a channel only because it was refused. */
  const kept = new Map<string, string>()

  onServerEvent('error', ({ message, refused }) => {
    if (typeof refused?.channel_id !== 'string' || typeof refused.content !== 'string' || !chat.channels.some(({ id }) => id === refused.channel_id)) return
    const draft = composer.getDraft(refused.channel_id)
    const restored = putBack(draft.text, kept.get(refused.channel_id) ?? '', messageText.toEditable(refused.content))
    kept.set(refused.channel_id, restored.kept)
    draft.text = restored.text
    draft.replyTo ??= chat.messages[refused.channel_id]?.find(({ id }) => id === refused.reply_to_message_id) ?? null
    draft.error = `Not sent: ${message}${/[.!?]$/.test(message) ? '' : '.'}`
  })
  onServerReset(() => kept.clear())
}
