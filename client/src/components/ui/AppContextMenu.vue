<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { closeMenu, getMenuSections, openedMenu, type MenuItem } from '../../ui/menus'
import { keepMenuInView } from '../../utils/menuPosition'

const element = ref<HTMLElement | null>(null)
const position = ref({ x: 0, y: 0 })
const sections = computed(() => openedMenu.value ? getMenuSections(openedMenu.value.kind, openedMenu.value.target) : [])

// Sections can grow while the menu is open.
watch([element, openedMenu, sections], () => {
  const menu = openedMenu.value
  if (!menu) return
  position.value = element.value ? keepMenuInView(element.value, menu.x, menu.side === 'above' ? menu.y - element.value.offsetHeight : menu.y) : { x: menu.x, y: menu.y }
}, { flush: 'post' })
watch(sections, (current) => { if (openedMenu.value && !current.length) closeMenu() })

const choose = (item: MenuItem) => {
  if (!item.keepOpen) closeMenu()
  void item.run?.()
}

const closeFromOutside = (event: Event) => {
  if (openedMenu.value && !element.value?.contains(event.target as Node)) closeMenu()
}
const moveFocus = (event: KeyboardEvent) => {
  const items = [...element.value?.querySelectorAll<HTMLElement>('[role="menuitem"]:enabled') ?? []]
  const index = items.indexOf(document.activeElement as HTMLElement)
  const next = { ArrowDown: index + 1, ArrowUp: index < 0 ? items.length - 1 : index - 1, Home: 0, End: items.length - 1 }[event.key]
  // Sliders in a menu need the arrows themselves.
  if (next === undefined || !items.length || (index < 0 && element.value?.contains(document.activeElement))) return
  event.preventDefault()
  event.stopPropagation()
  items[(next + items.length) % items.length]!.focus()
}
const onKeydown = (event: KeyboardEvent) => {
  if (!openedMenu.value) return
  if (event.key !== 'Escape') return moveFocus(event)
  event.stopPropagation()
  closeMenu()
}

onMounted(() => {
  window.addEventListener('mousedown', closeFromOutside, true)
  window.addEventListener('contextmenu', closeFromOutside, true)
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('resize', closeMenu)
})
onUnmounted(() => {
  window.removeEventListener('mousedown', closeFromOutside, true)
  window.removeEventListener('contextmenu', closeFromOutside, true)
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', closeMenu)
})
</script>

<template>
  <div
    v-if="openedMenu && sections.length"
    ref="element"
    class="long-press-menu fixed z-[70] min-w-[14rem] max-w-[min(20rem,calc(100vw-1rem))] max-h-[calc(100vh-1rem)] overflow-y-auto custom-scrollbar rounded-xl border border-white/10 bg-zinc-950 py-1 shadow-2xl backdrop-blur-md"
    :style="{ left: `${position.x}px`, top: `${position.y}px` }"
    role="menu"
    @contextmenu.prevent.stop
  >
    <div v-for="(section, index) in sections" :key="section.id" class="px-1" :class="index ? 'mt-1 border-t border-white/5 pt-1' : ''" role="group" :aria-label="section.title">
      <div v-if="section.title" class="truncate px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-zinc-500">{{ section.title }}</div>
      <template v-for="item in section.items" :key="item.id">
        <component :is="item.component" v-if="item.component" :target="openedMenu.target" @close="closeMenu" />
        <button
          v-else
          type="button"
          class="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-medium transition-colors hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-50"
          :class="item.danger ? 'text-red-400 hover:text-red-300' : 'text-zinc-300 hover:text-white'"
          :disabled="item.disabled"
          role="menuitem"
          @click="choose(item)"
        >
          <component :is="item.icon" v-if="item.icon" class="h-4 w-4 shrink-0" />
          <span v-else-if="item.color" class="h-2.5 w-2.5 shrink-0 rounded-full" :style="{ backgroundColor: item.color }"></span>
          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
          <span v-if="item.hint" class="shrink-0 text-[11px] uppercase tracking-wider text-zinc-500">{{ item.hint }}</span>
        </button>
      </template>
    </div>
  </div>
</template>
