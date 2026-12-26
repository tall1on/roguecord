<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { openEmojiPicker } from '../../../ui/emojiPicker'
import { errorText, type JoinMode } from '../../../utils/accessTypes'
import { TAG_LENGTH, type TagLook } from '../../../utils/serverTags'
import ServerTag from '../../common/ServerTag.vue'
import SettingsSwitch from '../user/SettingsSwitch.vue'

type Settings = { tag: TagLook | null; description: string; may_join: boolean; shows_foreign: boolean; join_mode: JoinMode }
type Form = { text: string; emoji: string | null; description: string; may_join: boolean; shows_foreign: boolean }

const chat = useChatStore()
const toForm = ({ tag, description, may_join, shows_foreign }: Settings): Form => ({ text: tag?.text ?? '', emoji: tag?.emoji ?? null, description, may_join, shows_foreign })
const saved = ref<Settings | null>(null)
const form = reactive<Form>({ text: '', emoji: null, description: '', may_join: false, shows_foreign: true })
const error = ref('')
const message = ref('')
const saving = ref(false)
const text = computed(() => form.text.trim())
const canSave = computed(() => !saving.value && !!saved.value && JSON.stringify({ ...form }) !== JSON.stringify(toForm(saved.value)))
const name = computed(() => chat.currentUser?.username ?? 'You')

const request = async (type: string, payload: object) => {
  saved.value = await chat.request(type, payload, (answer) => answer.type === 'tag_settings' ? answer.payload as Settings : null)
  Object.assign(form, toForm(saved.value))
}
onMounted(async () => {
  try {
    await request('get_tag_settings', {})
  } catch (reason) {
    error.value = errorText(reason)
  }
})
const chooseEmoji = () => openEmojiPicker({
  title: 'Emoji of the tag', clearLabel: 'No emoji', onSelect: ({ i }) => { form.emoji = i }, onClear: () => { form.emoji = null }
})
const save = async () => {
  if (!canSave.value) return
  saving.value = true
  error.value = message.value = ''
  try {
    await request('update_tag_settings', { ...form })
    message.value = 'Saved.'
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    saving.value = false
  }
}
const inputClass = 'mt-2 w-full rounded-lg border border-white/10 bg-zinc-950 p-2.5 text-sm font-normal normal-case tracking-normal text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50'
</script>

<template>
  <form class="max-w-2xl space-y-5 pb-6" @submit.prevent="save">
    <p class="text-sm text-zinc-400">Members can wear the tag of this server next to their name, here and on other servers. Whoever clicks it sees this server and can join.</p>
    <fieldset class="space-y-4 rounded-xl border border-white/5 bg-zinc-900 p-5" :disabled="!saved">
      <legend class="sr-only">The tag of this server</legend>
      <div class="flex flex-wrap items-end gap-3">
        <label class="block w-32 text-xs font-bold uppercase tracking-wider text-zinc-400">Tag
          <input v-model="form.text" type="text" :maxlength="TAG_LENGTH" autocomplete="off" spellcheck="false" placeholder="None" :class="inputClass" />
        </label>
        <button type="button" class="grid size-10.5 place-items-center rounded-lg border border-white/10 bg-zinc-950 text-xl text-zinc-400 transition-colors hover:border-indigo-500/40" :aria-label="form.emoji ? `Emoji of the tag: ${form.emoji}` : 'Choose an emoji for the tag'" title="Emoji" @click="chooseEmoji">
          <span v-if="form.emoji" v-twemoji="form.emoji" class="inline-flex"></span>
          <span v-else aria-hidden="true">+</span>
        </button>
        <p v-if="text" class="flex h-10.5 min-w-0 items-center gap-2 text-sm font-semibold text-white" aria-label="Preview"><span class="truncate">{{ name }}</span><ServerTag :tag="{ text, emoji: form.emoji }" plain /></p>
      </div>
      <p class="text-xs text-zinc-500">1 to {{ TAG_LENGTH }} letters or digits. Without one, this server has no tag, and nobody can look at it from outside.</p>
      <template v-if="text">
        <label class="block text-xs font-bold uppercase tracking-wider text-zinc-400">Description
          <textarea v-model="form.description" maxlength="300" rows="3" placeholder="What is this server about?" :class="inputClass" class="resize-y"></textarea>
        </label>
        <p class="text-xs text-zinc-500">Everybody who knows the address can then see the name, icon and description of this server and how many members are online.</p>
        <SettingsSwitch v-if="saved?.join_mode !== 'open'" v-model="form.may_join" label="Let people join from the tag" :description="`Without ${saved?.join_mode === 'password' ? 'the password' : 'an invite of their own'}. The tag then comes with an invite that everybody can use. You also find it on the page Invites.`" />
      </template>
    </fieldset>
    <div class="rounded-xl border border-white/5 bg-zinc-900 p-5">
      <SettingsSwitch v-model="form.shows_foreign" label="Show tags of other servers" description="Turn this off if members should not advertise other servers here." />
    </div>
    <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
    <p v-else-if="message" role="status" class="text-sm text-emerald-300">{{ message }}</p>
    <button type="submit" class="rounded-lg bg-indigo-600 px-6 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:bg-zinc-700 disabled:text-zinc-300" :disabled="!canSave">Save</button>
  </form>
</template>
