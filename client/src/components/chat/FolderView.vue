<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Folder, Upload, Users } from 'lucide-vue-next'
import { useChatStore, type Channel } from '../../stores/chat'
import { formatFileSize, formatTime, getFolderFileIconClass } from '../../utils/chatViewCore'
import { getHour12 } from '../../utils/timeFormat'
import { getFileIcon } from '../../utils/fileIcons'
import PhoneBackButton from '../layout/PhoneBackButton.vue'
import ChannelTopic from './ChannelTopic.vue'

const props = defineProps<{ channel: Channel }>()
defineEmits<{ 'open-members': [] }>()

const chatStore = useChatStore()
const files = computed(() => chatStore.folderFiles[props.channel.id] || [])
const canManageFolderFiles = computed(() => chatStore.canInChannel(props.channel.id, 'manage_folder_files'))
const folderFileInput = ref<HTMLInputElement | null>(null)
const isUploadingFolderFile = ref(false)
const folderUploadError = ref<string | null>(null)
const folderViewMode = ref<'list' | 'tiles'>('list')

const openFolderUploadPicker = () => {
  folderUploadError.value = null
  folderFileInput.value?.click()
}

const onFolderFilePicked = async (event: Event) => {
  const target = event.target as HTMLInputElement | null
  const file = target?.files?.[0] || null
  const channelId = props.channel.id
  if (!file || !canManageFolderFiles.value) {
    if (target) target.value = ''
    return
  }

  isUploadingFolderFile.value = true
  folderUploadError.value = null
  try {
    await chatStore.uploadFolderFile(channelId, file)
  } catch (error) {
    folderUploadError.value = error instanceof Error ? error.message : 'Failed to upload file'
  } finally {
    isUploadingFolderFile.value = false
    if (target) target.value = ''
  }
}

const requestFolderFileDownload = (fileId: string) => {
  const channelId = props.channel.id
  chatStore.downloadFolderFile(channelId, fileId)
}

const requestFolderFileDelete = (fileId: string, fileName: string) => {
  const channelId = props.channel.id
  if (!canManageFolderFiles.value) return

  const confirmed = window.confirm(`Delete file "${fileName}"? This cannot be undone.`)
  if (!confirmed) return

  chatStore.deleteFolderFile(channelId, fileId)
}

watch(
  () => props.channel.id,
  (channelId) => {
    folderUploadError.value = null
    chatStore.requestFolderFiles(channelId)
  },
  { immediate: true }
)
</script>

<template>
  <header class="h-14 border-b border-white/5 flex items-center justify-between gap-2 px-6 phone:px-4 shadow-xs shrink-0 bg-zinc-950/80 backdrop-blur-md relative z-10">
    <PhoneBackButton />
    <div class="flex min-w-0 flex-1 items-center gap-3 phone:flex-col phone:items-start phone:gap-0">
      <h2 class="font-bold text-white flex items-center text-[15px] min-w-0 max-w-full">
        <span v-twemoji="'📁'" class="text-zinc-500 text-lg mr-1.5 font-medium inline-flex items-center"></span>
        <span class="truncate">{{ channel.name }}</span>
      </h2>
      <ChannelTopic :channel="channel" />
    </div>
    <div class="flex items-center gap-2 shrink-0">
      <div class="flex items-center rounded-lg border border-white/5 bg-zinc-900/50 p-0.5">
        <button
          type="button"
          class="px-2.5 py-1 phone:py-2 text-xs rounded-md text-zinc-400 transition-colors font-medium"
          :class="folderViewMode === 'list' ? 'bg-zinc-800 text-white shadow-xs' : 'hover:bg-zinc-800/50 hover:text-zinc-300'"
          @click="folderViewMode = 'list'"
        >
          List
        </button>
        <button
          type="button"
          class="px-2.5 py-1 phone:py-2 text-xs rounded-md text-zinc-400 transition-colors font-medium"
          :class="folderViewMode === 'tiles' ? 'bg-zinc-800 text-white shadow-xs' : 'hover:bg-zinc-800/50 hover:text-zinc-300'"
          @click="folderViewMode = 'tiles'"
        >
          Tiles
        </button>
      </div>

      <template v-if="canManageFolderFiles">
        <input
          ref="folderFileInput"
          type="file"
          class="hidden"
          @change="onFolderFilePicked"
        />
        <button
          type="button"
          class="px-3 py-1.5 phone:py-2.5 text-sm rounded-sm bg-indigo-500 hover:bg-indigo-600 text-white disabled:opacity-60"
          :disabled="isUploadingFolderFile"
          :aria-label="isUploadingFolderFile ? 'Uploading...' : 'Upload File'"
          @click="openFolderUploadPicker"
        >
          <Upload class="hidden w-4 h-4 phone:block" :class="isUploadingFolderFile ? 'animate-pulse' : ''" />
          <span class="phone:hidden">{{ isUploadingFolderFile ? 'Uploading...' : 'Upload File' }}</span>
        </button>
      </template>
      <button type="button" class="-mr-2 grid h-11 w-9 shrink-0 place-items-center rounded-xl text-zinc-400 hover:text-white lg:hidden" title="Members" aria-label="Show members" @click="$emit('open-members')"><Users class="w-5 h-5" /></button>
    </div>
  </header>

  <main class="flex-1 overflow-y-auto p-4 custom-scrollbar">
    <p v-if="folderUploadError" class="mb-3 text-sm text-red-400">{{ folderUploadError }}</p>
    <p v-if="chatStore.lastError" class="mb-3 text-sm text-red-400">{{ chatStore.lastError }}</p>

    <div v-if="files.length === 0" class="h-full flex flex-col items-center justify-center text-zinc-500">
      <Folder class="w-16 h-16 mb-4 opacity-20" />
      <p class="text-sm font-medium">No files in this folder yet.</p>
    </div>

    <div v-else-if="folderViewMode === 'list'" class="space-y-2">
      <div
        v-for="file in files"
        :key="file.id"
        class="flex items-center justify-between gap-4 max-sm:flex-col max-sm:items-stretch max-sm:gap-3 rounded-xl border border-white/5 bg-zinc-900/60 px-4 py-3 hover:bg-zinc-900/80 transition-colors"
      >
        <div class="min-w-0 flex items-center gap-4">
          <div class="w-10 h-10 rounded-lg bg-zinc-800 border border-white/5 flex items-center justify-center shrink-0 shadow-xs group-hover:bg-zinc-700 transition-colors">
            <component
              :is="getFileIcon(file.original_name)"
              class="w-5 h-5"
              :class="getFolderFileIconClass(file.original_name)"
            />
          </div>
          <div class="min-w-0">
            <p class="truncate text-[13px] text-zinc-200 font-bold group-hover:text-white transition-colors">{{ file.original_name }}</p>
            <div class="flex flex-wrap items-center gap-x-1.5 text-[11px] font-medium text-zinc-500 mt-0.5">
              <span class="bg-zinc-800 px-1.5 py-0.5 border border-white/5 rounded-sm text-zinc-400">{{ formatFileSize(file.size_bytes) }}</span>
              <span>•</span>
              <span>{{ file.uploader_username || 'Unknown uploader' }}</span>
              <span>•</span>
              <span>{{ formatTime(file.created_at, getHour12()) }}</span>
            </div>
          </div>
        </div>
        <div class="shrink-0 flex items-center gap-2">
          <button
            type="button"
            class="max-sm:flex-1 px-3 py-1.5 phone:py-2.5 text-[13px] font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition-colors"
            @click="requestFolderFileDownload(file.id)"
          >
            Download
          </button>
          <button
            v-if="canManageFolderFiles"
            type="button"
            class="max-sm:flex-1 px-3 py-1.5 phone:py-2.5 text-[13px] font-medium rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 transition-colors"
            @click="requestFolderFileDelete(file.id, file.original_name)"
          >
            Delete
          </button>
        </div>
      </div>
    </div>

    <div v-else class="grid gap-4 phone:gap-3 grid-cols-[repeat(auto-fill,minmax(180px,1fr))] phone:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] p-2 phone:p-0">
      <div
        v-for="file in files"
        :key="file.id"
        class="group relative rounded-xl border border-white/5 bg-zinc-900/60 p-4 flex flex-col items-center justify-center hover:bg-zinc-800/80 hover:border-white/10 transition-all duration-300 shadow-xs overflow-hidden min-h-[160px]"
      >
        <div class="w-full flex flex-col items-center justify-center text-center gap-3 transition-transform duration-300 group-hover:-translate-y-2">
          <div class="flex justify-center items-center w-16 h-16 rounded-2xl bg-zinc-800 border border-white/5 shadow-xs text-zinc-400 group-hover:scale-110 group-hover:bg-zinc-700 transition-all duration-300">
            <component
              :is="getFileIcon(file.original_name)"
              class="w-8 h-8 shrink-0"
              :class="getFolderFileIconClass(file.original_name)"
            />
          </div>
          <div class="w-full">
            <p class="w-full truncate text-[13px] text-zinc-200 font-bold px-1 group-hover:text-white transition-colors" :title="file.original_name">{{ file.original_name }}</p>
            <p class="w-full text-[11px] font-medium text-zinc-500 mt-1 truncate px-1" :title="`${file.uploader_username || 'Unknown uploader'} • ${formatTime(file.created_at, getHour12())}`">
              {{ formatFileSize(file.size_bytes) }}
            </p>
          </div>
        </div>

        <div class="absolute inset-x-0 bottom-0 p-3 pt-6 w-full flex gap-1.5 opacity-0 group-hover:opacity-100 transition-all duration-300 bg-linear-to-t from-zinc-950 via-zinc-900/90 to-transparent translate-y-2 group-hover:translate-y-0 touch:static touch:mt-3 touch:p-0 touch:translate-y-0 touch:bg-none touch:opacity-100" :class="canManageFolderFiles ? 'grid grid-cols-2 phone:grid-cols-1' : 'flex justify-center'">
          <button
            type="button"
            class="w-full flex justify-center items-center py-1.5 touch:py-2.5 text-xs font-bold rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white transition-colors shadow-xs"
            @click="requestFolderFileDownload(file.id)"
            title="Download"
          >
            Download
          </button>
          <button
            v-if="canManageFolderFiles"
            type="button"
            class="w-full flex justify-center items-center py-1.5 touch:py-2.5 text-xs font-bold rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 hover:text-red-300 transition-colors shadow-xs"
            @click="requestFolderFileDelete(file.id, file.original_name)"
            title="Delete"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  </main>
</template>
