import { onScopeDispose, reactive, ref } from 'vue'
import { useChatStore } from '../stores/chat'
import { useExpressionsStore } from '../stores/expressions'
import { type ExpressionKind, suggestExpressionName } from '../utils/expressions'
import { prepareExpressionFile } from '../utils/expressionWorkerClient'

export type ExpressionUpload = { id: number; kind: ExpressionKind; fileName: string; state: 'waiting' | 'working' | 'failed' | 'changed'; message: string }

/** Uploads files one after another. What went wrong stays in the list until somebody closes it. */
export const useExpressionUploads = () => {
  const chat = useChatStore()
  const expressions = useExpressionsStore()
  const uploads = reactive<ExpressionUpload[]>([])
  const isWorking = ref(false)
  const waiting: { upload: ExpressionUpload; file: File }[] = []
  let nextId = 1
  let isStopped = false

  const close = (id: number) => {
    const index = uploads.findIndex((upload) => upload.id === id)
    if (index >= 0) uploads.splice(index, 1)
  }

  const run = async ({ upload, file }: { upload: ExpressionUpload; file: File }, connectionId: string | null) => {
    const { kind } = upload
    upload.state = 'working'
    try {
      const { base64, isCut } = await prepareExpressionFile(kind, file)
      if (isStopped || chat.activeConnectionId !== connectionId) return
      const taken = new Set(expressions.all.filter((entry) => entry.kind === kind).map(({ name }) => name.toLowerCase()))
      const name = suggestExpressionName(kind, file.name, taken)
      await expressions.create({ kind, name, data_base64: base64 })
      if (!isCut) return close(upload.id)
      upload.state = 'changed'
      upload.message = 'Only the first 5 seconds were kept'
    } catch (error) {
      upload.state = 'failed'
      upload.message = error instanceof Error ? error.message : 'Could not upload this file'
    }
  }

  const add = async (kind: ExpressionKind, files: readonly File[]) => {
    for (const file of files) {
      const upload = reactive<ExpressionUpload>({ id: nextId++, kind, fileName: file.name, state: 'waiting', message: '' })
      uploads.push(upload)
      waiting.push({ upload, file })
    }
    if (isWorking.value) return
    isWorking.value = true
    const connectionId = chat.activeConnectionId
    // Another server was opened meanwhile: the files were not meant for that one.
    for (let next = waiting.shift(); next && !isStopped && chat.activeConnectionId === connectionId; next = waiting.shift()) await run(next, connectionId)
    isWorking.value = false
  }
  onScopeDispose(() => { isStopped = true })

  return { uploads, isWorking, add, close }
}
