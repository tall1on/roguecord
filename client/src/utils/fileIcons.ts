import { Archive, Code2, File, FileText, Film, Image, Music2 } from 'lucide-vue-next'
import type { Component } from 'vue'
import { getFolderFileCategory, type FolderFileCategory } from './chatViewCore'

const icons: Record<FolderFileCategory, Component> = {
  image: Image,
  video: Film,
  audio: Music2,
  archive: Archive,
  code: Code2,
  text: FileText,
  pdf: FileText,
  generic: File
}

export const getFileIcon = (fileName: string) => icons[getFolderFileCategory(fileName)]
export const getFileCategoryIcon = (category: FolderFileCategory) => icons[category]
