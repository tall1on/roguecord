<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChatStore, type User } from '../../stores/chat'
import ActionDialog from './ActionDialog.vue'
import DialogField from './DialogField.vue'

const props = defineProps<{ user: User }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const nickname = ref(props.user.nickname ?? '')
const isOwn = computed(() => props.user.id === chatStore.currentUser?.id)
const accountName = computed(() => props.user.account_name || props.user.username)

const run = () => chatStore.request('set_nickname', { user_id: props.user.id, nickname: nickname.value.trim() || null }, (message) =>
  message?.type === 'nickname_updated' && message.payload?.user_id === props.user.id ? true : null)
</script>

<template>
  <ActionDialog
    :title="isOwn ? 'Change your nickname' : `Change nickname: ${user.username}`"
    description="Everybody on this server sees the nickname. Other servers keep the account name."
    action="Save"
    :run="run"
    @close="emit('close')"
  >
    <DialogField v-slot="{ id, fieldClass }" label="Nickname" :hint="`Leave it empty to show the account name, ${accountName}.`">
      <input :id="id" v-model="nickname" type="text" maxlength="32" autocomplete="off" autofocus :class="fieldClass" :placeholder="accountName" />
    </DialogField>
  </ActionDialog>
</template>
