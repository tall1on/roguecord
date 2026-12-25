<script setup lang="ts">
import { ref } from 'vue'
import { useChatStore, type Category } from '../../stores/chat'
import DialogFrame from '../ui/DialogFrame.vue'

const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const name = ref('')
const error = ref('')
const creating = ref(false)

const create = async () => {
  const categoryName = name.value.trim()
  error.value = categoryName ? '' : 'Category name is required'
  if (error.value || creating.value) return
  creating.value = true
  const known = new Set(chatStore.activeServerCategories.map(({ id }) => id))
  try {
    // Older servers announce the category on its own, newer ones send the whole list.
    await chatStore.request('create_category', { name: categoryName }, ({ type, payload }) => {
      const added: Category[] = type === 'category_created' ? [payload.category] : type === 'categories_reordered' ? payload.categories ?? [] : []
      return added.some((category) => category.name === categoryName && !known.has(category.id)) ? true : null
    })
    emit('close')
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Failed to create category'
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <DialogFrame title="Create Category" @close="emit('close')">
    <form id="create-category" @submit.prevent="create">
      <label class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Category Name</span>
        <input v-model="name" type="text" autofocus class="w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium text-white placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-indigo-500" placeholder="new-category" />
      </label>
      <p v-if="error" class="mt-2 text-xs font-medium text-red-400" role="alert">{{ error }}</p>
    </form>
    <template #actions>
      <button type="button" class="px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Cancel</button>
      <button type="submit" form="create-category" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:opacity-50" :disabled="creating">Create Category</button>
    </template>
  </DialogFrame>
</template>
