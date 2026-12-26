<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, Plus, SmilePlus, Trash2 } from 'lucide-vue-next'
import { useChatStore, type ForumTag } from '../../../stores/chat'
import { requestThread } from '../../../ui/threads'
import { MAX_FORUM_TAGS, MAX_TAG_NAME } from '../../../utils/channelRules'
import EmojiPickerPanel from '../../common/EmojiPickerPanel.vue'
import type { ChannelSettingsTarget } from '../channelSections'
import SaveBar from '../SaveBar.vue'
import SettingsSwitch from '../user/SettingsSwitch.vue'

const props = defineProps<{ target: ChannelSettingsTarget }>()
const emit = defineEmits<{ dirty: [value: boolean] }>()

/** New tags have no id yet. `key` is only for the list here. */
type EditedTag = { key: number; id?: string; name: string; emoji: string | null }

const chat = useChatStore()
const channel = computed(() => chat.channels.find(({ id }) => id === props.target.id))
let keys = 0
const toEdited = (tags: readonly ForumTag[]): EditedTag[] => tags.map((tag) => ({ key: ++keys, ...tag }))
const describe = (tags: readonly { id?: string; name: string; emoji: string | null }[]) => JSON.stringify(tags.map(({ id, name, emoji }) => [id, name.trim(), emoji]))

const tags = ref<EditedTag[]>([])
const required = ref(false)
const reset = () => {
  tags.value = toEdited(channel.value?.tags ?? [])
  required.value = !!channel.value?.tag_required
}
reset()

const tagsChanged = computed(() => describe(tags.value) !== describe(channel.value?.tags ?? []))
const touched = ref(false)
const touch = () => { touched.value = true }
const isDirty = computed(() => tagsChanged.value || required.value !== !!channel.value?.tag_required)
const saving = ref(false)
const saved = ref(false)
const error = ref('')
watch(isDirty, (value) => {
  if (value) saved.value = false
  emit('dirty', value)
})
// A change by somebody else shows up while nothing is being edited here.
watch(() => channel.value && [describe(channel.value.tags ?? []), channel.value.tag_required].join(), (_, before) => {
  if (before !== undefined && !touched.value) reset()
})
const discard = () => {
  touched.value = false
  error.value = ''
  reset()
}
const save = async () => {
  if (saving.value || !isDirty.value) return
  const names = tags.value.map(({ name }) => name.trim().toLowerCase())
  error.value = names.some((name) => !name) ? 'Every tag needs a name' : new Set(names).size < names.length ? 'Two tags have the same name' : ''
  if (error.value) return
  saving.value = true
  try {
    await requestThread('update_forum', {
      channel_id: props.target.id,
      ...(tagsChanged.value ? { tags: tags.value.map(({ id, name, emoji }) => ({ id, name, emoji })) } : {}),
      tag_required: required.value
    }, 'forum_updated')
    discard()
    saved.value = true
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Could not save'
  } finally {
    saving.value = false
  }
}

const add = () => {
  touch()
  tags.value.push({ key: ++keys, name: '', emoji: null })
}
const remove = (index: number) => {
  touch()
  tags.value.splice(index, 1)
}
const move = (index: number, by: number) => {
  touch()
  const [tag] = tags.value.splice(index, 1)
  tags.value.splice(index + by, 0, tag!)
}

/** The tag whose emoji is being picked. */
const pickingKey = ref<number | null>(null)
const picker = ref<HTMLElement | null>(null)
const pick = (emoji: string | null) => {
  const tag = tags.value.find(({ key }) => key === pickingKey.value)
  if (tag) {
    touch()
    tag.emoji = emoji
  }
  pickingKey.value = null
}
const onPointerDown = ({ target }: PointerEvent) => {
  if (target instanceof Element && !picker.value?.contains(target) && !target.closest('[data-emoji-button]')) pickingKey.value = null
}
/** Closes only the picker, not the whole dialog. */
const onEscape = (event: KeyboardEvent) => {
  if (pickingKey.value === null) return
  event.preventDefault()
  event.stopPropagation()
  pickingKey.value = null
}
onMounted(() => document.addEventListener('pointerdown', onPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onPointerDown))

const buttonClass = 'grid h-9 w-9 shrink-0 place-items-center rounded-lg text-zinc-400 transition-colors enabled:hover:bg-zinc-800 enabled:hover:text-white disabled:opacity-30 touch:h-11 touch:w-11'
</script>

<template>
  <form class="max-w-2xl space-y-6" @submit.prevent="save" @keydown.escape="onEscape">
    <section>
      <h3 class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Tags</h3>
      <p class="mb-3 text-xs text-zinc-500">Members choose them for their posts, and everybody can filter by them. A deleted tag disappears from its posts.</p>
      <ul class="space-y-2">
        <li v-for="(tag, index) in tags" :key="tag.key" class="flex items-center gap-1">
          <button type="button" data-emoji-button :class="buttonClass" class="border border-white/10 bg-zinc-900 text-base" :aria-label="`Emoji of the tag ${tag.name || 'without a name'}`" title="Emoji" @click="pickingKey = pickingKey === tag.key ? null : tag.key">
            <span v-if="tag.emoji" :key="tag.emoji" v-twemoji="tag.emoji" class="inline-flex"></span>
            <SmilePlus v-else class="h-4 w-4" />
          </button>
          <input v-model="tag.name" type="text" :maxlength="MAX_TAG_NAME" placeholder="Name" aria-label="Name of the tag" class="min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-2 text-sm font-medium text-white placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50 touch:min-h-11" @input="touch" />
          <button type="button" :class="buttonClass" :disabled="index === 0" aria-label="Move up" title="Move up" @click="move(index, -1)"><ArrowUp class="h-4 w-4" /></button>
          <button type="button" :class="buttonClass" :disabled="index === tags.length - 1" aria-label="Move down" title="Move down" @click="move(index, 1)"><ArrowDown class="h-4 w-4" /></button>
          <button type="button" :class="buttonClass" :aria-label="`Delete the tag ${tag.name}`" title="Delete" @click="remove(index)"><Trash2 class="h-4 w-4" /></button>
        </li>
      </ul>
      <div ref="picker" class="relative">
        <EmojiPickerPanel :open="pickingKey !== null" class="left-0 top-2" action="Clear" @action="pick(null)" @select="pick($event.i)" />
      </div>
      <button v-if="tags.length < MAX_FORUM_TAGS" type="button" class="mt-3 flex min-h-9 items-center gap-1.5 rounded-lg bg-zinc-800 px-3 text-sm font-medium text-zinc-200 hover:bg-zinc-700 touch:min-h-11" @click="add"><Plus class="h-4 w-4" />Add tag</button>
      <p v-else class="mt-3 text-xs text-zinc-500">A forum can have up to {{ MAX_FORUM_TAGS }} tags.</p>
    </section>
    <SettingsSwitch :model-value="required" label="Posts need a tag" description="Only counts while there are tags." @update:model-value="required = $event; touch()" />
    <button type="submit" class="hidden" tabindex="-1">Save</button>
  </form>
  <SaveBar :dirty="isDirty" :saving="saving" :saved="saved" :error="error" @save="save" @discard="discard" />
</template>
