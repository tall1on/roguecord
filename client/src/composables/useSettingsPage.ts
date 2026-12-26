import { computed, onMounted, ref, type Ref } from 'vue'
import { useChatStore } from '../stores/chat'
import { errorText } from '../utils/accessTypes'

type Options<Answer, Form> = {
  /** The messages that ask for the settings and save them. Both are answered with `answer`. */
  get: string
  save: string
  answer: string
  /** What of the answer is edited. */
  read: (answer: Answer) => Form
  /** What is sent to save it. */
  write?: (form: Form) => object
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** A page of settings that loads when it opens and saves on its own. Use `SaveBar` below it. */
export const useSettingsPage = <Answer, Form>({ get, save: saveType, answer, read, write = (form) => form as object }: Options<Answer, Form>) => {
  const chat = useChatStore()
  const loaded = ref(null) as Ref<Answer | null>
  const form = ref(null) as Ref<Form | null>
  const stored = ref('')
  /** Goes up whenever the form was replaced, for fields that keep a text of their own. */
  const revision = ref(0)
  const error = ref('')
  const saving = ref(false)
  const saved = ref(false)
  const dirty = computed(() => form.value !== null && JSON.stringify(form.value) !== stored.value)

  const ask = (type: string, payload: object): Promise<Answer> => {
    const request_id = crypto.randomUUID()
    return chat.request(type, { ...payload, request_id }, (message) =>
      message?.type === answer && message.payload?.request_id === request_id ? message.payload as Answer : null)
  }
  const show = (settings: Answer) => {
    loaded.value = settings
    form.value = copy(read(settings))
    stored.value = JSON.stringify(form.value)
    revision.value++
  }

  /** Sends something and shows the settings that come back. False if the server refused. */
  const run = async (type: string, payload: object = {}, keepForm = false): Promise<boolean> => {
    if (saving.value) return false
    saving.value = true
    error.value = ''
    saved.value = false
    try {
      const settings = await ask(type, payload)
      if (keepForm) loaded.value = settings
      else show(settings)
      return true
    } catch (reason) {
      error.value = errorText(reason)
      return false
    } finally {
      saving.value = false
    }
  }

  const save = async () => {
    if (form.value !== null && await run(saveType, write(form.value))) saved.value = true
  }
  const discard = () => {
    if (loaded.value) show(loaded.value)
    error.value = ''
  }
  onMounted(() => run(get))

  return { loaded, form, revision, dirty, saving, saved, error, run, save, discard }
}
