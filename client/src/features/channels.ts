import { Pencil, Plus, Trash2 } from 'lucide-vue-next'
import { useChatStore } from '../stores/chat'
import { openChannelSettings, openCreateCategory, openCreateChannel } from '../ui/channelDialogs'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { getChannelTypes } from '../utils/channelTypes'

export const startChannels = () => {
  const chat = useChatStore()

  const createItems = (categoryId: string | null): MenuItem[] => {
    const items: MenuItem[] = chat.canInCategory(categoryId, 'manage_channels')
      ? getChannelTypes().map(({ type, icon, createLabel }) => ({ id: `create-${type}`, label: createLabel, icon, run: () => openCreateChannel({ categoryId, type }) }))
      : []
    if (chat.currentUserHasPermission('manage_channels')) items.push({ id: 'create-category', label: 'Create category', icon: Plus, run: openCreateCategory })
    return items
  }

  // Servers without permissions per channel cannot edit channels either.
  addMenuSection('channel', {
    id: 'edit',
    order: 450,
    items: ({ channel }) => chat.hasChannelPermissions && chat.canInChannel(channel.id, 'manage_channels')
      ? [{ id: 'edit', label: 'Edit channel', icon: Pencil, run: () => openChannelSettings({ type: 'channel', id: channel.id }) }]
      : []
  })
  addMenuSection('category', {
    id: 'edit',
    order: 450,
    items: ({ categoryId }) => categoryId && chat.hasChannelPermissions && chat.canInCategory(categoryId, 'manage_channels')
      ? [{ id: 'edit', label: 'Edit category', icon: Pencil, run: () => openChannelSettings({ type: 'category', id: categoryId }) }]
      : []
  })

  addMenuSection('channel', {
    id: 'delete',
    order: 900,
    items: ({ channel }) => chat.canInChannel(channel.id, 'manage_channels')
      ? [{
          id: 'delete',
          label: 'Delete channel',
          icon: Trash2,
          danger: true,
          run: () => { if (confirm(`Delete #${channel.name}? This cannot be undone.`)) chat.deleteChannel(channel.id) }
        }]
      : []
  })

  addMenuSection('category', {
    id: 'delete',
    order: 900,
    items: ({ categoryId }) => {
      const isEmpty = !chat.activeServerChannels.some((channel) => (channel.category_id ?? null) === categoryId)
      const allowed = categoryId ? chat.canInCategory(categoryId, 'manage_channels') : chat.currentUserHasPermission('manage_channels')
      const name = categoryId ? chat.activeServerCategories.find((category) => category.id === categoryId)?.name : 'Channels'
      if (!isEmpty || !allowed || !name) return []
      return [{
        id: 'delete',
        label: 'Delete category',
        icon: Trash2,
        danger: true,
        run: () => {
          if (!confirm(`Delete category ${name}? This cannot be undone.`)) return
          if (categoryId) chat.deleteCategory(categoryId)
          else chat.deleteUncategorizedCategory()
        }
      }]
    }
  })

  // New channels go where the menu was opened.
  addMenuSection('channel', { id: 'create', order: 500, items: ({ channel }) => channel.type === 'thread' ? [] : createItems(channel.category_id ?? null) })
  addMenuSection('category', { id: 'create', order: 500, items: ({ categoryId }) => createItems(categoryId) })
  addMenuSection('channelList', { id: 'create', order: 500, items: () => createItems(null) })
}
