import type { MessageAttachment, MessageEmbed, MessageMentions, MessageReaction, PresenceStatus } from '../stores/chat'
import { mentionsUser, type MentionNames } from './mentions'
import { renderMessageHtml } from './messageHtml'
import { toPlainText } from './messageText'
import { isAdminRoleKey, isAllUsersRoleKey } from './serverPermissions'

export type FolderFileCategory = 'image' | 'video' | 'audio' | 'archive' | 'code' | 'text' | 'pdf' | 'generic'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mkv', 'mov', 'avi', 'wmv', 'm4v'])
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'])
const ARCHIVE_EXTENSIONS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'])
const CODE_EXTENSIONS = new Set(['js', 'ts', 'vue', 'jsx', 'tsx', 'json', 'html', 'css', 'scss', 'md', 'py', 'java', 'c', 'cpp', 'cs', 'go', 'rs', 'php', 'sql'])
const TEXT_EXTENSIONS = new Set(['txt', 'log', 'csv'])

const INLINE_IMAGE_EXTENSIONS = ['apng', 'avif', 'bmp', 'gif', 'ico', 'cur', 'jpg', 'jpeg', 'jfif', 'pjpeg', 'pjp', 'png', 'webp']
const INLINE_VIDEO_EXTENSIONS = ['mp4', 'webm', 'ogv', 'mov']
const INLINE_AUDIO_EXTENSIONS = ['mp3', 'm4a', 'ogg', 'oga', 'wav', 'weba', 'flac', 'aac']

export const FOLDER_FILE_CATEGORY_ICON_CLASSES: Record<FolderFileCategory, string> = {
  image: 'text-emerald-400',
  video: 'text-purple-400',
  audio: 'text-pink-400',
  archive: 'text-amber-400',
  code: 'text-sky-400',
  text: 'text-cyan-400',
  pdf: 'text-red-400',
  generic: 'text-zinc-400'
}

export const getFileExtension = (fileName: string): string => {
  const trimmed = (fileName || '').trim()
  const dotIndex = trimmed.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === trimmed.length - 1) {
    return ''
  }
  return trimmed.slice(dotIndex + 1).toLowerCase()
}

export const getFolderFileCategory = (fileName: string): FolderFileCategory => {
  const extension = getFileExtension(fileName)
  if (!extension) return 'generic'
  if (IMAGE_EXTENSIONS.has(extension)) return 'image'
  if (VIDEO_EXTENSIONS.has(extension)) return 'video'
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio'
  if (ARCHIVE_EXTENSIONS.has(extension)) return 'archive'
  if (extension === 'pdf') return 'pdf'
  if (CODE_EXTENSIONS.has(extension)) return 'code'
  if (TEXT_EXTENSIONS.has(extension)) return 'text'
  return 'generic'
}

export const getFolderFileIconClassForCategory = (category: FolderFileCategory): string => {
  return FOLDER_FILE_CATEGORY_ICON_CLASSES[category]
}

export const getFolderFileIconClass = (fileName: string): string => {
  return getFolderFileIconClassForCategory(getFolderFileCategory(fileName))
}

export const formatFileSize = (sizeBytes: number): string => {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return '0 B'
  if (sizeBytes < 1024) return `${sizeBytes} B`
  const kb = sizeBytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  const gb = mb / 1024
  return `${gb.toFixed(1)} GB`
}

export const normalizeDisplayDate = (dateString: string): Date => {
  const normalizedDateString = /(?:[zZ]|[+-]\d{2}:\d{2})$/.test(dateString)
    ? dateString
    : `${dateString}Z`
  return new Date(normalizedDateString)
}

export const formatTime = (dateString: string, hour12?: boolean): string => {
  const date = normalizeDisplayDate(dateString)
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12 })
}

export const getMessageDayKey = (dateString: string): string => {
  const date = normalizeDisplayDate(dateString)
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

export const formatDateDivider = (dateString: string, nowMs: number = Date.now()): string => {
  const date = normalizeDisplayDate(dateString)
  const now = new Date(nowMs)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate())

  if (target.getTime() === today.getTime()) {
    return 'Today'
  }

  if (target.getTime() === yesterday.getTime()) {
    return 'Yesterday'
  }

  return date.toLocaleDateString([], {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  })
}

export type ChatViewRoleSource = {
  id: string
  key: string
  name: string
  color?: string | null
  position?: number | null
}

export type ChatViewRole = {
  id: string
  key: string
  name: string
  color: string | null
  position: number
}

export const toChatViewRole = (role: ChatViewRoleSource): ChatViewRole => ({
  id: typeof role.id === 'string' ? role.id : '',
  key: typeof role.key === 'string' ? role.key : '',
  name: typeof role.name === 'string' ? role.name : '',
  color: typeof role.color === 'string' ? role.color : null,
  position: typeof role.position === 'number' && Number.isFinite(role.position) ? role.position : 0
})

export type ChatViewRoleContext = {
  roles: ChatViewRole[]
  rolesById: Map<string, ChatViewRole>
  rolesByKey: Map<string, ChatViewRole>
}

export const createChatViewRoleContext = (roles: readonly ChatViewRoleSource[]): ChatViewRoleContext => {
  const normalizedRoles = roles.map(toChatViewRole)
  const rolesById = new Map<string, ChatViewRole>()
  const rolesByKey = new Map<string, ChatViewRole>()
  for (const role of normalizedRoles) {
    rolesById.set(role.id, role)
    if (!rolesByKey.has(role.key)) {
      rolesByKey.set(role.key, role)
    }
  }
  return {
    roles: normalizedRoles,
    rolesById,
    rolesByKey
  }
}

export type ChatViewUserSource = {
  id: string
  username: string
  avatar_url?: string | null
  status?: string | null
  status_emoji?: string | null
  status_text?: string | null
  role?: string | null
  role_ids?: readonly string[] | null
  roles?: readonly ChatViewRoleSource[] | null
}

export type ChatViewUser = {
  id: string
  username: string
  avatar_url: string | null
  status: string | null
  status_emoji: string | null
  status_text: string | null
  role: string
  role_ids: string[]
  roles: ChatViewRole[]
}

export const toChatViewUser = (user: ChatViewUserSource): ChatViewUser => ({
  id: typeof user.id === 'string' ? user.id : '',
  username: typeof user.username === 'string' ? user.username : '',
  avatar_url: typeof user.avatar_url === 'string' ? user.avatar_url : null,
  status: typeof user.status === 'string' ? user.status : null,
  status_emoji: typeof user.status_emoji === 'string' ? user.status_emoji : null,
  status_text: typeof user.status_text === 'string' ? user.status_text : null,
  role: typeof user.role === 'string' ? user.role : '',
  role_ids: Array.isArray(user.role_ids) ? [...user.role_ids] : [],
  roles: Array.isArray(user.roles) ? user.roles.map(toChatViewRole) : []
})

const createFallbackRole = (roleKey: string): ChatViewRole => ({
  id: roleKey,
  key: roleKey,
  name: roleKey,
  color: null,
  position: isAdminRoleKey(roleKey) ? Number.MAX_SAFE_INTEGER : 0
})

export const getServerRoleByKey = (roleContext: ChatViewRoleContext, roleKey: string | null | undefined): ChatViewRole | null => {
  const normalizedRoleKey = typeof roleKey === 'string' ? roleKey.trim() : ''
  if (!normalizedRoleKey) {
    return null
  }
  return roleContext.rolesByKey.get(normalizedRoleKey) || null
}

export const resolveUserServerRoles = (user: ChatViewUser | null | undefined, roleContext: ChatViewRoleContext): ChatViewRole[] => {
  if (!user) {
    return []
  }

  const userRoles = Array.isArray(user.roles) ? user.roles : []
  if (userRoles.length > 0) {
    return userRoles
  }

  const userRoleIds = Array.isArray(user.role_ids) ? user.role_ids : []
  const rolesById = userRoleIds.length > 0
    ? roleContext.roles.filter((role) => userRoleIds.includes(role.id))
    : []
  if (rolesById.length > 0) {
    return rolesById
  }

  const fallbackRoleKey = user.role || 'user'
  const fallbackRole = getServerRoleByKey(roleContext, fallbackRoleKey)
  return [fallbackRole || createFallbackRole(fallbackRoleKey)]
}

export const getPrimaryServerRole = (user: ChatViewUser | null | undefined, roleContext: ChatViewRoleContext): ChatViewRole | null => {
  const resolvedRoles = resolveUserServerRoles(user, roleContext)
  return [...resolvedRoles]
    .filter((role) => !isAllUsersRoleKey(role.key))
    .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name))[0]
    || resolvedRoles[0]
    || null
}

export const getServerRoleColor = (roleContext: ChatViewRoleContext, roleKey: string | null | undefined): string | null => {
  return getServerRoleByKey(roleContext, roleKey)?.color || null
}

export const getMessageRoleColor = (message: { user?: ChatViewUser | null }, roleContext: ChatViewRoleContext): string | null => {
  const role = getPrimaryServerRole(message.user, roleContext)
  return role?.color || getServerRoleColor(roleContext, message.user?.role || 'all_users')
}

export const getUserRoleKeys = (user: ChatViewUser | null | undefined, roleContext: ChatViewRoleContext): string[] => {
  const primaryRole = user?.role || 'user'
  const keys = resolveUserServerRoles(user, roleContext).map((role) => role.key).filter(Boolean)
  return Array.from(new Set([primaryRole, ...keys]))
}

export const userHasRole = (
  user: ChatViewUser | null | undefined,
  roleKeys: readonly string[],
  roleContext: ChatViewRoleContext
): boolean => {
  const keys = new Set(getUserRoleKeys(user, roleContext))
  return roleKeys.some((roleKey) => keys.has(roleKey))
}

export const normalizePresenceStatus = (status: unknown): PresenceStatus => {
  return status === 'idle' || status === 'dnd' || status === 'invisible' ? status : 'online'
}

export const isUserEffectivelyOnline = (
  user: ChatViewUser | null | undefined,
  onlineUserIds: ReadonlySet<string>
): boolean => {
  if (!user?.id || !onlineUserIds.has(user.id)) {
    return false
  }
  return normalizePresenceStatus(user.status) !== 'invisible'
}

export const getUserPresenceStatus = (
  user: ChatViewUser | null | undefined,
  onlineUserIds: ReadonlySet<string>
): PresenceStatus => {
  if (!user?.id) {
    return 'invisible'
  }
  if (!onlineUserIds.has(user.id)) {
    return 'invisible'
  }
  return normalizePresenceStatus(user.status)
}

export const getPresenceStatusColorClass = (status: PresenceStatus): string => {
  switch (status) {
    case 'idle':
      return 'bg-amber-400'
    case 'dnd':
      return 'bg-red-500'
    case 'invisible':
      return 'bg-zinc-600'
    default:
      return 'bg-green-500'
  }
}

export const getUserStatusLine = (user: Pick<ChatViewUser, 'status_emoji' | 'status_text'>): string => {
  const emoji = user.status_emoji?.trim() || ''
  const text = user.status_text?.trim() || ''
  if (emoji && text) {
    return `${emoji} ${text}`
  }
  return emoji || text || ''
}

export type ChatViewReplyLike = {
  content?: string | null
  user?: { username?: string | null } | null
  attachments?: readonly unknown[] | null
}

export const getReplyAuthorName = (message: ChatViewReplyLike | null | undefined): string => {
  return message?.user?.username || 'Unknown User'
}

export const getReplyPreviewText = (message: ChatViewReplyLike | null | undefined, names: MentionNames): string => {
  if (!message) {
    return ''
  }
  const content = typeof message.content === 'string' ? toPlainText(message.content, names, { preview: true }) : ''
  if (content) {
    return content
  }
  if (Array.isArray(message.attachments) && message.attachments.length > 0) {
    return message.attachments.length === 1
      ? '1 attachment'
      : `${message.attachments.length} attachments`
  }
  return 'Message'
}

export type ChatViewAttachment = MessageAttachment
export type ChatViewEmbed = MessageEmbed
export type ChatViewReaction = MessageReaction

export type ChatViewReplyReferenceSource = {
  content?: string | null
  user?: ChatViewUserSource | null
  attachments?: readonly ChatViewAttachment[] | null
}

export type ChatViewReplyReferenceInput = {
  content: string
  user: ChatViewUser | null
  attachments: ChatViewAttachment[]
}

export type ChatViewMessageSource = {
  id: string
  channel_id: string
  content?: string | null
  created_at: string
  user?: ChatViewUserSource | null
  embeds?: readonly ChatViewEmbed[] | null
  attachments?: readonly ChatViewAttachment[] | null
  reply_to_message?: ChatViewReplyReferenceSource | null
  reactions?: readonly ChatViewReaction[] | null
  mentions?: MessageMentions | null
  sticker?: unknown
}

export type ChatViewMessageInput = {
  id: string
  channel_id: string
  content: string
  created_at: string
  user: ChatViewUser | null
  embeds: ChatViewEmbed[]
  attachments: ChatViewAttachment[]
  reply_to_message: ChatViewReplyReferenceInput | null
  reactions: ChatViewReaction[]
  mentions: MessageMentions | null
  /** The text only names the sticker, which is shown instead. */
  isSticker?: boolean
}

export const toChatViewEmbed = (embed: ChatViewEmbed): ChatViewEmbed => ({
  type: embed.type,
  provider: typeof embed.provider === 'string' ? embed.provider : '',
  url: typeof embed.url === 'string' ? embed.url : '',
  displayUrl: typeof embed.displayUrl === 'string' ? embed.displayUrl : '',
  title: typeof embed.title === 'string' ? embed.title : '',
  description: typeof embed.description === 'string' ? embed.description : null,
  thumbnailUrl: typeof embed.thumbnailUrl === 'string' ? embed.thumbnailUrl : null,
  embedUrl: typeof embed.embedUrl === 'string' ? embed.embedUrl : null,
  authorName: embed.authorName ?? null,
  authorUsername: embed.authorUsername ?? null,
  publishedAt: embed.publishedAt ?? null,
  mediaType: embed.mediaType ?? null,
  mediaUrl: embed.mediaUrl ?? null,
  mediaThumbnailUrl: embed.mediaThumbnailUrl ?? null
})

export const toChatViewAttachment = (attachment: ChatViewAttachment): ChatViewAttachment => ({
  id: attachment.id,
  original_name: attachment.original_name,
  mime_type: typeof attachment.mime_type === 'string' ? attachment.mime_type : null,
  size_bytes: attachment.size_bytes,
  url: typeof attachment.url === 'string' ? attachment.url : null
})

export const toChatViewReaction = (reaction: ChatViewReaction): ChatViewReaction => ({
  emoji: reaction.emoji,
  count: reaction.count,
  reacted_by_current_user: reaction.reacted_by_current_user
})

export const toChatViewMessage = (message: ChatViewMessageSource): ChatViewMessageInput => ({
  id: message.id,
  channel_id: message.channel_id,
  content: typeof message.content === 'string' ? message.content : '',
  created_at: message.created_at,
  user: message.user ? toChatViewUser(message.user) : null,
  embeds: Array.isArray(message.embeds) ? message.embeds.map(toChatViewEmbed) : [],
  attachments: Array.isArray(message.attachments) ? message.attachments.map(toChatViewAttachment) : [],
  reply_to_message: message.reply_to_message
    ? {
      content: typeof message.reply_to_message.content === 'string' ? message.reply_to_message.content : '',
      user: message.reply_to_message.user ? toChatViewUser(message.reply_to_message.user) : null,
      attachments: Array.isArray(message.reply_to_message.attachments)
        ? message.reply_to_message.attachments.map(toChatViewAttachment)
        : []
    }
    : null,
  reactions: Array.isArray(message.reactions) ? message.reactions.map(toChatViewReaction) : [],
  mentions: message.mentions
    ? { users: [...message.mentions.users], roles: [...message.mentions.roles], everyone: message.mentions.everyone }
    : null,
  isSticker: !!message.sticker
})

export type ChatViewAttachmentInlineKind = 'image' | 'video' | 'audio' | null

export const getAttachmentMimeType = (attachment: Pick<ChatViewAttachment, 'mime_type'>): string => {
  return attachment.mime_type?.split(';', 1)[0]?.trim().toLowerCase() || ''
}

export const getAttachmentExtension = (attachment: Pick<ChatViewAttachment, 'original_name' | 'url'>): string => {
  const rawFileName = attachment.original_name || attachment.url || ''
  const normalizedFileName = rawFileName.split(/[?#]/, 1)[0]?.trim() || ''
  const dotIndex = normalizedFileName.lastIndexOf('.')

  if (dotIndex <= 0 || dotIndex === normalizedFileName.length - 1) {
    return ''
  }

  return normalizedFileName.slice(dotIndex + 1).trim().toLowerCase()
}

export const isInlineImageAttachment = (
  attachment: Pick<ChatViewAttachment, 'mime_type' | 'original_name' | 'url'>
): boolean => {
  const mimeType = getAttachmentMimeType(attachment)
  if (mimeType.startsWith('image/')) {
    return mimeType !== 'image/svg+xml'
  }
  return INLINE_IMAGE_EXTENSIONS.includes(getAttachmentExtension(attachment))
}

export const isInlineVideoAttachment = (
  attachment: Pick<ChatViewAttachment, 'mime_type' | 'original_name' | 'url'>
): boolean => {
  const mimeType = getAttachmentMimeType(attachment)
  if (mimeType.startsWith('video/')) {
    return ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'].includes(mimeType)
  }
  return INLINE_VIDEO_EXTENSIONS.includes(getAttachmentExtension(attachment))
}

export const isInlineAudioAttachment = (
  attachment: Pick<ChatViewAttachment, 'mime_type' | 'original_name' | 'url'>
): boolean => {
  const mimeType = getAttachmentMimeType(attachment)
  if (mimeType.startsWith('audio/')) {
    return ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/flac', 'audio/aac'].includes(mimeType)
  }
  return INLINE_AUDIO_EXTENSIONS.includes(getAttachmentExtension(attachment))
}

export const getAttachmentInlineKind = (
  attachment: Pick<ChatViewAttachment, 'mime_type' | 'original_name' | 'url'>
): ChatViewAttachmentInlineKind => {
  const attachmentUrl = attachment.url?.trim()
  if (!attachmentUrl) {
    return null
  }
  if (isInlineImageAttachment(attachment)) {
    return 'image'
  }
  if (isInlineVideoAttachment(attachment)) {
    return 'video'
  }
  if (isInlineAudioAttachment(attachment)) {
    return 'audio'
  }
  return null
}

export const isInlineAttachment = (
  attachment: Pick<ChatViewAttachment, 'mime_type' | 'original_name' | 'url'>
): boolean => {
  return getAttachmentInlineKind(attachment) !== null
}

export const getAttachmentDisplayLabel = (attachment: Pick<ChatViewAttachment, 'original_name'>): string => {
  return attachment.original_name
}

export type ChatViewXPostMeta = {
  username: string
  postId: string
  authorName: string | null
}

export const normalizeHost = (host: string): string => host.toLowerCase().replace(/^www\./, '').replace(/^m\./, '')

export const getXPostMeta = (embed: ChatViewEmbed): ChatViewXPostMeta | null => {
  if (embed.type !== 'x') {
    return null
  }

  try {
    const parsed = new URL(embed.url)
    const pathParts = parsed.pathname.split('/').filter(Boolean)
    if (pathParts.length < 3 || pathParts[1]?.toLowerCase() !== 'status') {
      return null
    }

    const username = pathParts[0] || ''
    const postId = pathParts[2] || ''
    if (!username || !postId) {
      return null
    }

    return {
      username: embed.authorUsername || username,
      postId,
      authorName: embed.authorName || null
    }
  } catch (_error) {
    return null
  }
}

export const getXEmbedMediaSrc = (embed: ChatViewEmbed): string | null => {
  if (embed.type !== 'x') {
    return null
  }
  if (embed.mediaType === 'image' && embed.mediaUrl) {
    return embed.mediaUrl
  }
  if (embed.mediaThumbnailUrl) {
    return embed.mediaThumbnailUrl
  }
  return embed.thumbnailUrl || null
}

export const getMessageEmbeds = (message: { embeds?: readonly ChatViewEmbed[] | null }): ChatViewEmbed[] => {
  return Array.isArray(message.embeds) ? message.embeds : []
}

const SUPPRESSED_LINK_EMBED_TYPES = new Set<MessageEmbed['type']>(['spotify', 'youtube'])
const EMBED_TYPES_WITHOUT_FALLBACK_LINK = new Set<MessageEmbed['type']>(['spotify', 'youtube', 'twitch', 'x'])

export const getSuppressedEmbedUrls = (message: { embeds?: readonly ChatViewEmbed[] | null }): Set<string> => {
  const suppressedUrls = new Set<string>()
  for (const embed of getMessageEmbeds(message)) {
    if (!SUPPRESSED_LINK_EMBED_TYPES.has(embed.type) || !embed.url) {
      continue
    }
    suppressedUrls.add(embed.url)
  }
  return suppressedUrls
}

export const shouldHideMessageContent = (message: { content?: string | null; embeds?: readonly ChatViewEmbed[] | null }): boolean => {
  const content = typeof message.content === 'string' ? message.content.trim() : ''
  if (!content) {
    return false
  }

  const suppressedUrls = getSuppressedEmbedUrls(message)
  if (suppressedUrls.size === 0) {
    return false
  }

  const contentTokens = content.split(/\s+/)
  if (contentTokens.length !== 1) {
    return false
  }

  return suppressedUrls.has(contentTokens[0]!)
}

export const getTrustedEmbedIframeSrc = (embed: ChatViewEmbed, parentHost: string = 'localhost'): string | null => {
  if (!embed.embedUrl || typeof embed.embedUrl !== 'string') {
    return null
  }
  try {
    const parsed = new URL(embed.embedUrl)
    if (parsed.protocol !== 'https:') {
      return null
    }
    const host = normalizeHost(parsed.hostname)

    if (embed.type === 'youtube') {
      if (host !== 'youtube.com' || !parsed.pathname.startsWith('/embed/')) {
        return null
      }
      return parsed.toString()
    }

    if (embed.type === 'twitch') {
      if (host !== 'player.twitch.tv' && host !== 'clips.twitch.tv') {
        return null
      }
      const normalizedParentHost = (parentHost || 'localhost').toLowerCase()
      parsed.searchParams.set('parent', normalizedParentHost)
      return parsed.toString()
    }

    if (embed.type === 'spotify') {
      if (host !== 'spotify.com' && host !== 'open.spotify.com') {
        return null
      }
      if (!parsed.pathname.startsWith('/embed/')) {
        return null
      }
      return parsed.toString()
    }

    return null
  } catch (_error) {
    return null
  }
}

export const getEmbedContainerClass = (embed: ChatViewEmbed): string => {
  if (embed.type === 'spotify') {
    return 'max-w-[420px] overflow-hidden rounded-lg border border-[#3f4147] bg-[#2b2d31]'
  }
  if (embed.type === 'x') {
    return 'max-w-[560px] overflow-hidden rounded-xl border border-[#3f4147] bg-[#111214]'
  }
  return 'max-w-[560px] overflow-hidden rounded-lg border border-[#3f4147] bg-[#2b2d31]'
}

export const getEmbedIframeClass = (embed: ChatViewEmbed): string => {
  return embed.type === 'spotify'
    ? 'block w-full h-[152px] border-0'
    : 'w-full aspect-video border-b border-[#3f4147]'
}

export const shouldShowEmbedFallbackLink = (embed: ChatViewEmbed): boolean => {
  return !EMBED_TYPES_WITHOUT_FALLBACK_LINK.has(embed.type)
}

export type ChatViewEmbedView = {
  type: MessageEmbed['type']
  provider: string
  url: string
  displayUrl: string
  title: string
  description: string | null
  thumbnailUrl: string | null
  mediaType: 'image' | 'video' | null
  containerClass: string
  iframeClass: string
  iframeSrc: string | null
  showFallbackLink: boolean
  xMeta: ChatViewXPostMeta | null
  xAuthorHeading: string
  xMediaSrc: string | null
}

export const createEmbedView = (embed: ChatViewEmbed, parentHost: string): ChatViewEmbedView => {
  const xMeta = getXPostMeta(embed)
  return {
    type: embed.type,
    provider: embed.provider,
    url: embed.url,
    displayUrl: embed.displayUrl,
    title: embed.title,
    description: embed.description ?? null,
    thumbnailUrl: embed.thumbnailUrl ?? null,
    mediaType: embed.mediaType ?? null,
    containerClass: getEmbedContainerClass(embed),
    iframeClass: getEmbedIframeClass(embed),
    iframeSrc: getTrustedEmbedIframeSrc(embed, parentHost),
    showFallbackLink: shouldShowEmbedFallbackLink(embed),
    xMeta,
    xAuthorHeading: xMeta?.authorName || embed.title,
    xMediaSrc: getXEmbedMediaSrc(embed)
  }
}

export type ChatViewAttachmentView = {
  id: string
  url: string | null
  displayLabel: string
  sizeLabel: string
  inlineKind: ChatViewAttachmentInlineKind
  isInline: boolean
  fileCategory: FolderFileCategory
  iconClass: string
}

export const createAttachmentView = (attachment: ChatViewAttachment): ChatViewAttachmentView => {
  const inlineKind = getAttachmentInlineKind(attachment)
  const fileCategory = getFolderFileCategory(attachment.original_name)
  return {
    id: attachment.id,
    url: attachment.url ?? null,
    displayLabel: getAttachmentDisplayLabel(attachment),
    sizeLabel: formatFileSize(attachment.size_bytes),
    inlineKind,
    isInline: inlineKind !== null,
    fileCategory,
    iconClass: getFolderFileIconClassForCategory(fileCategory)
  }
}

export const sortMessageReactions = (reactions: readonly ChatViewReaction[] | null | undefined): ChatViewReaction[] => {
  if (!Array.isArray(reactions)) {
    return []
  }
  return reactions
    .map((reaction) => ({
      emoji: reaction.emoji,
      count: reaction.count,
      reacted_by_current_user: reaction.reacted_by_current_user
    }))
    .sort((a, b) => a.emoji.localeCompare(b.emoji))
}

export type ChatViewReplyPreview = {
  authorName: string
  previewText: string
}

export const createReplyPreview = (reply: ChatViewReplyReferenceInput | null | undefined, names: MentionNames): ChatViewReplyPreview | null => {
  if (!reply) {
    return null
  }
  return {
    authorName: getReplyAuthorName(reply),
    previewText: getReplyPreviewText(reply, names)
  }
}

export type ChatViewDividerEntry = {
  type: 'divider'
  key: string
  label: string
}

export type ChatViewMessageEntry = {
  type: 'message'
  key: string
  messageId: string
  channelId: string
  authorUsername: string
  authorAvatarUrl: string | null
  roleColor: string | null
  timeLabel: string
  reply: ChatViewReplyPreview | null
  contentHtml: string | null
  mentionsMe: boolean
  attachments: ChatViewAttachmentView[]
  embeds: ChatViewEmbedView[]
  reactions: ChatViewReaction[]
}

export type ChatViewEntry = ChatViewDividerEntry | ChatViewMessageEntry

export type ChatViewMessagesInput = {
  channelId: string
  messages: ChatViewMessageInput[]
  now: number
  /** The setting for times. Undefined is like the system. */
  hour12?: boolean
  embedParentHost: string
  currentUserId: string | null
  currentUserRoleIds: string[]
  roleContext: ChatViewRoleContext
  mentionNames: MentionNames
}

const createMessageViewEntry = (message: ChatViewMessageInput, input: ChatViewMessagesInput): ChatViewMessageEntry => {
  const hiddenContent = shouldHideMessageContent(message)
  const contentHtml = message.content && !hiddenContent && !message.isSticker
    ? renderMessageHtml(message.content, input.mentionNames, message.mentions)
    : null
  const user = message.user
  return {
    type: 'message',
    key: message.id,
    messageId: message.id,
    channelId: message.channel_id,
    authorUsername: user?.username || 'Unknown User',
    authorAvatarUrl: user?.avatar_url || null,
    roleColor: getMessageRoleColor(message, input.roleContext),
    timeLabel: formatTime(message.created_at, input.hour12),
    reply: createReplyPreview(message.reply_to_message, input.mentionNames),
    contentHtml,
    mentionsMe: mentionsUser(
      { mentions: message.mentions ?? undefined },
      input.currentUserId ? { id: input.currentUserId, role_ids: input.currentUserRoleIds } : null
    ),
    attachments: message.attachments.map(createAttachmentView),
    embeds: message.embeds.map((embed) => createEmbedView(embed, input.embedParentHost)),
    reactions: sortMessageReactions(message.reactions)
  }
}

export const buildMessageViewEntries = (input: ChatViewMessagesInput): ChatViewEntry[] => {
  const entries: ChatViewEntry[] = []
  let previousDayKey: string | null = null
  for (const message of input.messages) {
    const dayKey = getMessageDayKey(message.created_at)
    if (dayKey !== previousDayKey) {
      entries.push({
        type: 'divider',
        key: `divider-${dayKey}`,
        label: formatDateDivider(message.created_at, input.now)
      })
      previousDayKey = dayKey
    }
    entries.push(createMessageViewEntry(message, input))
  }
  return entries
}

export type ChatViewMembersInput = {
  users: ChatViewUser[]
  roleContext: ChatViewRoleContext
  onlineUserIds: string[]
}

export type ChatViewMemberViewData = {
  id: string
  roleColor: string | null
  onlineColor: string
  offlineColor: string
  statusLine: string
  presenceStatus: PresenceStatus
  presenceColorClass: string
  roleHeading: string
}

export type ChatViewMemberListGroup = {
  roleId: string
  heading: string
  color: string
  memberIds: string[]
}

export type ChatViewMemberListView = {
  groups: ChatViewMemberListGroup[]
  offlineMemberIds: string[]
  membersById: Record<string, ChatViewMemberViewData>
}

export const buildMemberListView = (input: ChatViewMembersInput): ChatViewMemberListView => {
  const { users, roleContext } = input
  const onlineUserIds = new Set(input.onlineUserIds)
  const roleMap = new Map<string, ChatViewRole>()
  for (const role of roleContext.roles) {
    roleMap.set(role.id, role)
    roleMap.set(role.key, role)
  }

  const getDisplayRole = (user: ChatViewUser): ChatViewRole | null => {
    return getPrimaryServerRole(user, roleContext) || roleMap.get(user.role) || null
  }

  const getDisplayRoleName = (user: ChatViewUser): string => {
    const role = getDisplayRole(user)
    if (role) {
      return role.name
    }
    return user.role || 'all users'
  }

  const getDisplayRoleColor = (user: ChatViewUser): string | null => {
    return getDisplayRole(user)?.color || getServerRoleColor(roleContext, user.role) || null
  }

  const getRoleHeading = (user: ChatViewUser): string => {
    const label = getDisplayRoleName(user)
    return label.endsWith('s') ? label : `${label}s`
  }

  const isHiddenSystemMember = (user: ChatViewUser): boolean => {
    return userHasRole(user, ['system'], roleContext)
      || (userHasRole(user, ['bot'], roleContext) && user.username === 'RSS Bot')
  }

  const visibleUsers = users.filter((user) => !isHiddenSystemMember(user))
  const onlineUsers = visibleUsers.filter((user) => isUserEffectivelyOnline(user, onlineUserIds))
  const offlineUsers = visibleUsers.filter((user) => !isUserEffectivelyOnline(user, onlineUserIds))

  const onlineByRole: Record<string, ChatViewUser[]> = {}
  for (const user of onlineUsers) {
    const role = getPrimaryServerRole(user, roleContext)?.id || user.role || 'all_users'
    if (!onlineByRole[role]) {
      onlineByRole[role] = []
    }
    onlineByRole[role].push(user)
  }

  const sortedRoles = Object.keys(onlineByRole).sort((a, b) => {
    const roleA = roleMap.get(a)
    const roleB = roleMap.get(b)
    if ((roleA?.key || a) === 'admin') return -1
    if ((roleB?.key || b) === 'admin') return 1
    const positionA = roleA?.position ?? 0
    const positionB = roleB?.position ?? 0
    if (positionA !== positionB) return positionB - positionA
    return (roleA?.name || a || 'all users').localeCompare(roleB?.name || b || 'all users')
  })

  const membersById: Record<string, ChatViewMemberViewData> = {}
  for (const user of visibleUsers) {
    const presenceStatus = getUserPresenceStatus(user, onlineUserIds)
    const roleColor = getDisplayRoleColor(user) || null
    membersById[user.id] = {
      id: user.id,
      roleColor,
      onlineColor: roleColor || 'var(--color-zinc-300)',
      offlineColor: roleColor ? `${roleColor}b3` : 'var(--color-zinc-500)',
      statusLine: getUserStatusLine(user),
      presenceStatus,
      presenceColorClass: getPresenceStatusColorClass(presenceStatus),
      roleHeading: getRoleHeading(user)
    }
  }

  const groups: ChatViewMemberListGroup[] = sortedRoles.map((roleId) => {
    const sortedMembers = [...(onlineByRole[roleId] || [])].sort((a, b) => a.username.localeCompare(b.username))
    const firstMember = sortedMembers[0]
    const firstView = firstMember ? membersById[firstMember.id] : null
    return {
      roleId,
      heading: firstView?.roleHeading || (firstMember ? getRoleHeading(firstMember) : 'Members'),
      color: firstView?.roleColor || 'var(--color-zinc-500)',
      memberIds: sortedMembers.map((user) => user.id)
    }
  })

  const offlineMemberIds = [...offlineUsers]
    .sort((a, b) => a.username.localeCompare(b.username))
    .map((user) => user.id)

  return {
    groups,
    offlineMemberIds,
    membersById
  }
}