import { computed, ref, shallowRef } from 'vue'
import { useVoiceControlStore } from '../../stores/voiceControl'

type Dragged = { userId: string; channelId: string }

/** Shared by all channels of the list. */
const dragged = shallowRef<Dragged | null>(null)
const TYPE = 'application/x-roguecord-member'

/** Moving somebody in a call to another channel by dragging. Touch screens use the menu. */
export function useMemberDrag(channelId: () => string) {
  const control = useVoiceControlStore()
  const canDrag = !window.matchMedia('(hover: none)').matches
  const isOver = ref(false)
  const accepts = () => !!dragged.value && control.moveTargets(dragged.value.channelId).some(({ id }) => id === channelId())

  const source = (userId: string) => canDrag && control.canActOn(channelId(), userId, 'move_members') ? {
    draggable: true,
    onDragstart: (event: DragEvent) => {
      event.stopPropagation()
      event.dataTransfer?.setData(TYPE, userId)
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
      dragged.value = { userId, channelId: channelId() }
    },
    onDragend: () => { dragged.value = null }
  } : {}

  // Capturing, because the row below handles the same events to sort channels.
  const dropTarget = computed(() => canDrag ? {
    class: isOver.value && dragged.value ? 'rounded-lg bg-indigo-500/10 ring-1 ring-indigo-400/60' : '',
    onDragoverCapture: (event: DragEvent) => {
      if (!dragged.value) return
      event.stopPropagation()
      isOver.value = accepts()
      if (isOver.value) event.preventDefault()
    },
    onDragleave: (event: DragEvent) => {
      if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) isOver.value = false
    },
    onDropCapture: (event: DragEvent) => {
      isOver.value = false
      if (!dragged.value) return
      event.stopPropagation()
      event.preventDefault()
      const { userId, channelId: from } = dragged.value
      if (accepts()) void control.moveMember(from, userId, channelId())
      dragged.value = null
    }
  } : {})

  return { source, dropTarget }
}
