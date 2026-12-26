<script setup lang="ts">
import { computed, ref } from 'vue'
import { Paperclip, X } from 'lucide-vue-next'
import { useChatStore, type Channel, type Message, type Thread } from '../../stores/chat'
import { useComposerStore } from '../../stores/composer'
import { useMessageTextStore } from '../../stores/messageText'
import { openThread, requestThread, saveThread } from '../../ui/threads'
import { AUTO_ARCHIVE_MINUTES, DEFAULT_AUTO_ARCHIVE_MINUTES, MAX_TAGS_PER_POST, MAX_THREAD_NAME } from '../../utils/channelRules'
import { formatFileSize } from '../../utils/chatViewCore'
import { formatSpan } from '../../utils/dateText'
import { MAX_MESSAGE_LENGTH } from '../../utils/messageText'
import { suggestThreadName } from '../../utils/threadListCore'
import MessageTextField from '../chat/MessageTextField.vue'
import ActionDialog from '../dialogs/ActionDialog.vue'
import DialogField from '../dialogs/DialogField.vue'
import TagPicker from './TagPicker.vue'

/** Starts a thread or post in `channel`, optionally from a message in it. With `thread`, it changes that one instead. */
const props = defineProps<{ channel: Channel; message?: Message; thread?: Thread }>()
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const composer = useComposerStore()
const messageText = useMessageTextStore()

const isPost = props.channel.type === 'forum'
const noun = isPost ? 'post' : 'thread'
const hasMessage = !props.thread && !props.message
/** Those of the channel at this moment, because somebody can change them meanwhile. */
const tags = computed(() => chat.channels.find(({ id }) => id === props.channel.id)?.tags ?? [])
const needsTag = computed(() => isPost && !!tags.value.length && !!chat.channels.find(({ id }) => id === props.channel.id)?.tag_required)

const name = ref(props.thread?.name ?? suggestThreadName(messageText.toPlain(props.message?.content ?? '', { preview: true })))
const text = ref('')
const files = ref<File[]>([])
const tagIds = ref<string[]>([...props.thread?.tag_ids ?? []])
const archiveMinutes = ref(props.thread?.auto_archive_minutes ?? DEFAULT_AUTO_ARCHIVE_MINUTES)

const storedText = computed(() => messageText.toStored(text.value.trim()))
const chosenTags = computed(() => tagIds.value.filter((id) => tags.value.some((tag) => tag.id === id)))
const tooLong = computed(() => storedText.value.length - MAX_MESSAGE_LENGTH)
const isReady = computed(() => !!name.value.trim() && tooLong.value <= 0 && (!needsTag.value || chosenTags.value.length > 0)
  && (!isPost || !hasMessage || !!storedText.value || files.value.length > 0))

const mayAttach = computed(() => chat.canInChannel(props.channel.id, 'attach_files'))
const fileInput = ref<HTMLInputElement | null>(null)
const textField = ref<InstanceType<typeof MessageTextField> | null>(null)
const addFiles = (added: FileList | null | undefined) => { if (mayAttach.value) files.value = [...files.value, ...added ?? []] }
const onPicked = (event: Event) => {
  const input = event.target as HTMLInputElement
  addFiles(input.files)
  input.value = ''
}
const onPaste = (event: ClipboardEvent) => {
  if (!event.clipboardData?.files.length || !mayAttach.value) return
  event.preventDefault()
  addFiles(event.clipboardData.files)
}
const percent = computed(() => {
  const progress = chat.pendingMessageUploadProgress
  const total = progress?.reduce((sum, { totalBytes }) => sum + totalBytes, 0)
  return progress && total ? Math.round(progress.reduce((sum, { loadedBytes }) => sum + loadedBytes, 0) / total * 100) : null
})

let done = false
const create = (upload_ids: string[]) => requestThread('create_thread', {
  channel_id: props.channel.id,
  message_id: props.message?.id,
  name: name.value,
  content: storedText.value,
  upload_ids,
  auto_archive_minutes: archiveMinutes.value,
  ...(isPost ? { tag_ids: chosenTags.value } : {})
}, 'thread_created', ({ thread }) => thread as Thread)

const run = async () => {
  if (props.thread) {
    const { thread } = props
    await saveThread(thread.id, {
      ...(name.value.trim() === thread.name ? {} : { name: name.value }),
      ...(archiveMinutes.value === thread.auto_archive_minutes ? {} : { auto_archive_minutes: archiveMinutes.value }),
      ...(isPost && [...chosenTags.value].sort().join() !== [...thread.tag_ids].sort().join() ? { tag_ids: chosenTags.value } : {})
    })
    done = true
    return
  }
  // Uploads share one progress display with the messages.
  if (files.value.length && composer.isSending) throw new Error('Wait until your other upload is done')
  const thread = files.value.length ? await chat.uploadMessageFiles(props.channel.id, files.value, create) : await create([])
  done = true
  openThread(thread)
}

const close = () => {
  if (!done && hasMessage && (text.value.trim() || files.value.length) && !confirm(`Discard this ${noun}?`)) return
  emit('close')
}
</script>

<template>
  <ActionDialog
    :title="thread ? `Edit ${noun}` : `New ${noun}`"
    :description="message ? 'It starts from this message, which will show a link to it.' : thread ? '' : `In ${channel.name}`"
    :action="thread ? 'Save' : isPost ? 'Post' : 'Create thread'"
    :disabled="!isReady"
    :run="run"
    @close="close"
  >
    <blockquote v-if="message?.content" class="line-clamp-3 break-words border-l-2 border-zinc-700 pl-3 text-sm text-zinc-400">{{ messageText.toPlain(message.content) }}</blockquote>

    <DialogField v-slot="{ id, fieldClass }" :label="isPost ? 'Title' : 'Name'">
      <input :id="id" v-model="name" type="text" :maxlength="MAX_THREAD_NAME" required autofocus autocomplete="off" :class="fieldClass" />
    </DialogField>

    <div v-if="isPost && tags.length">
      <p class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Tags{{ needsTag ? '' : ' (optional)' }}</p>
      <TagPicker v-model="tagIds" :tags="tags" label="Tags" :max="MAX_TAGS_PER_POST" />
    </div>

    <div v-if="hasMessage">
      <p class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">{{ isPost ? 'Text' : 'First message (optional)' }}</p>
      <div class="flex items-start gap-2 rounded-lg border border-white/5 bg-zinc-900 p-2.5 focus-within:ring-1 focus-within:ring-indigo-500">
        <!-- Enter starts a new line here, because posts tend to be longer than messages. -->
        <MessageTextField
          ref="textField"
          v-model="text"
          :class="isPost ? 'min-h-24' : 'min-h-10'"
          :channel-id="channel.id"
          :label="isPost ? 'Text' : 'First message'"
          @paste="onPaste"
          @submit="textField?.insert('\n')"
        />
        <button v-if="mayAttach" type="button" class="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white touch:h-11 touch:w-11" aria-label="Attach files" title="Attach files" @click="fileInput?.click()">
          <Paperclip class="h-4 w-4" />
        </button>
        <input ref="fileInput" type="file" multiple class="hidden" @change="onPicked" />
      </div>
      <p v-if="tooLong > 0" class="mt-1.5 text-xs text-red-400">{{ tooLong }} characters too many.</p>
      <ul v-if="files.length" class="mt-2 space-y-1.5">
        <li v-for="(file, index) in files" :key="`${file.name}-${index}`" class="flex items-center gap-2 rounded-md bg-zinc-900/70 px-3 py-1.5 text-sm">
          <span class="min-w-0 flex-1 truncate text-zinc-200">{{ file.name }}</span>
          <span class="shrink-0 text-xs text-zinc-500">{{ formatFileSize(file.size) }}</span>
          <button type="button" class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-white touch:h-10 touch:w-10" :aria-label="`Remove ${file.name}`" @click="files = files.filter((_, entry) => entry !== index)">
            <X class="h-4 w-4" />
          </button>
        </li>
      </ul>
      <p v-if="percent !== null" class="mt-2 text-xs text-indigo-200" role="status">Uploading {{ percent }}%</p>
    </div>

    <DialogField v-slot="{ id, fieldClass }" label="Archive without new messages after" hint="Archived ones leave the channel list. A new message brings them back.">
      <select :id="id" v-model="archiveMinutes" :class="fieldClass">
        <option v-for="minutes in AUTO_ARCHIVE_MINUTES" :key="minutes" :value="minutes">{{ formatSpan(minutes * 60) }}</option>
      </select>
    </DialogField>
  </ActionDialog>
</template>
