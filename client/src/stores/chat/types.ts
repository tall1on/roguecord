import type { Poll } from '../../utils/polls';
import type { ChannelType } from '../../utils/channelRules';
import type { ServerPermission } from '../../utils/serverPermissions';
import type { TagLook } from '../../utils/serverTags';

/** What a part of the store does with messages from the server, by message type. */
export type MessageHandlers = Record<string, (payload: any, normalized: boolean) => void | Promise<void>>;

export interface User {
  id: string;
  /** The nickname if there is one. */
  username: string;
  account_name?: string;
  nickname?: string | null;
  avatar_url: string | null;
  avatar_mime_type?: string | null;
  driver_avatar_url?: string | null;
  driver_avatar_mime_type?: string | null;
  status_emoji?: string | null;
  status_text?: string | null;
  status?: PresenceStatus;
  role: string;
  role_ids?: string[];
  roles?: ServerRole[];
  created_at: string;
  /** An account that a program uses. */
  is_bot?: boolean | number;
  /** Set by `utils/messageOrigins.ts` for the author of a message that came through a webhook. */
  is_webhook?: boolean;
}

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible';

export interface Category {
  id: string;
  name: string;
  position: number;
}

export interface Channel {
  id: string;
  category_id: string | null;
  name: string;
  type: ChannelType;
  position: number;
  feed_url?: string | null;
  topic?: string | null;
  /** How long members wait between two messages. 0 is off. */
  slowmode_seconds?: number;
  /** 0 is no limit. Older servers have none of these. */
  user_limit?: number;
  /** kbit/s. Null is the best quality. */
  audio_bitrate?: number | null;
  has_password?: number;
  /** Who made this temporary channel. */
  temporary_owner_id?: string | null;
  /** Set on the AFK channel only. */
  afk_minutes?: number | null;
  /** What posts in a forum can be sorted with. */
  tags?: ForumTag[];
  tag_required?: number;
  /** The rest is only set for threads. This is the channel they belong to. */
  parent_id?: string;
  locked?: boolean;
  archived?: boolean;
}

export interface ForumTag {
  id: string;
  name: string;
  emoji: string | null;
}

/** A conversation inside a text channel, or a post in a forum. Its messages are those of the channel with the same id. */
export interface Thread {
  id: string;
  parent_id: string;
  name: string;
  creator_id: string;
  /** The message it was started from, or the first message of a post. */
  starter_message_id: string | null;
  /** Times are milliseconds since 1970. */
  created_at: number;
  last_activity_at: number;
  message_count: number;
  archived: boolean;
  auto_archive_minutes: number;
  locked: boolean;
  pinned: boolean;
  tag_ids: string[];
}

export interface FolderChannelFile {
  id: string;
  channel_id: string;
  original_name: string;
  storage_name?: string;
  mime_type: string | null;
  size_bytes: number;
  uploader_user_id: string;
  uploader_username?: string;
  created_at: string;
  updated_at: string;
}

export type MessageEmbedType = 'youtube' | 'twitch' | 'spotify' | 'x' | 'link';

export interface MessageEmbed {
  type: MessageEmbedType;
  provider: string;
  url: string;
  displayUrl: string;
  title: string;
  description: string | null;
  thumbnailUrl: string | null;
  embedUrl: string | null;
  authorName?: string | null;
  authorUsername?: string | null;
  publishedAt?: string | null;
  mediaType?: 'image' | 'video' | null;
  mediaUrl?: string | null;
  mediaThumbnailUrl?: string | null;
}

export interface MessageReaction {
  emoji: string;
  count: number;
  reacted_by_current_user: boolean;
}

export interface Message {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  created_at: string;
  user?: User;
  embeds?: MessageEmbed[];
  attachments?: MessageAttachment[];
  reply_to_message_id?: string | null;
  reply_to_message?: MessageReplyReference | null;
  /** When the text was last changed. */
  edited_at?: string | null;
  pinned_at?: string | null;
  pinned_by?: string | null;
  reactions: MessageReaction[];
  /** Whom the message mentions. The server decides this, so it only names what the author may mention. */
  mentions?: MessageMentions;
  /** Set if the message is a sticker. The name is the one it had when it was sent. */
  sticker?: { id: string; name: string } | null;
  poll?: Poll;
  /** The thread that was started from this message. */
  thread?: Thread | null;
  /** The webhook it came through, with the name and picture of this message. */
  webhook?: MessageWebhook | null;
  /** The command it answers, and who used it. */
  command?: { name: string; user_id: string | null } | null;
  rich_embeds?: RichEmbed[];
  /** All text of the rich embeds, made by the client. */
  embed_text?: string;
  /** What the server adds about the message it replies to. */
  reply_origin?: { webhook?: MessageWebhook; text?: string; is_bot?: boolean } | null;
}

export interface MessageWebhook {
  id: string;
  name: string;
  avatar_url: string | null;
}

/** A card that a webhook or bot made. Pictures are on the server, or `attachment://name` for a file of the message. */
export interface RichEmbed {
  title?: string;
  url?: string;
  description?: string;
  /** 0xRRGGBB */
  color?: number;
  author?: { name: string; url?: string; icon?: string };
  fields?: { name: string; value: string; inline?: boolean }[];
  image?: string;
  thumbnail?: string;
  footer?: { text: string; icon?: string };
  /** ISO 8601 */
  timestamp?: string;
}

export interface MessageMentions {
  users: string[];
  roles: string[];
  everyone: boolean;
}

export interface MessageReplyReference {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  created_at: string;
  user?: User;
  attachments?: MessageAttachment[];
  reactions?: MessageReaction[];
  embed_text?: string;
}

export interface MessageAttachment {
  id: string;
  message_id?: string;
  original_name: string;
  mime_type: string | null;
  size_bytes: number;
  storage_provider?: 'data_dir' | 's3';
  storage_key?: string | null;
  url: string | null;
}

export interface PendingMessageUploadProgress {
  fileName: string;
  loadedBytes: number;
  totalBytes: number;
}

export interface ChannelUnreadState {
  channel_id: string;
  unread: boolean | number;
  last_read_message_id?: string | null;
  last_read_message_created_at?: string | null;
  latest_message_id?: string | null;
  latest_message_created_at?: string | null;
  /** Unread messages that mention the signed-in member. */
  mention_message_ids?: string[];
}

export interface ChannelMessagePageState {
  /** Older messages. */
  hasMore: boolean;
  /** The loaded messages end before the newest one, as after a jump into the history. */
  hasNewer: boolean;
  isLoading: boolean;
  oldestMessageCreatedAt: string | null;
  oldestMessageId: string | null;
  newestMessageCreatedAt: string | null;
  newestMessageId: string | null;
  /** Messages that arrived but are not shown because of `hasNewer`. */
  missed: string[];
  initialized: boolean;
}

export interface SavedConnection {
  id: string;
  name: string;
  address: string;
  iconUrl?: string | null;
  cachedIconUrl?: string | null;
  /** What the server said last about itself, for the tag that members wear on other servers. */
  serverId?: string;
  tag?: TagLook | null;
}

export interface Server {
  id: string;
  name: string;
  title: string;
  iconPath?: string | null;
  updatedAt?: string | null;
  rulesChannelId?: string | null;
  welcomeChannelId?: string | null;
  storageType?: 'data_dir' | 's3';
  /** Missing on older servers. */
  tag?: TagLook | null;
}

export interface ServerStorageS3Settings {
  provider: 'generic_s3' | 'cloudflare_r2';
  providerUrl: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  hasAccessKey: boolean;
  hasSecretKey: boolean;
}

export interface ServerStorageTestResult {
  ok: boolean;
  message: string;
}

export type ServerStorageMigrationStatus = 'idle' | 'running' | 'failed';

export interface ServerStorageMigrationState {
  status: ServerStorageMigrationStatus;
  target: 'data_dir' | 's3' | null;
  total: number;
  done: number;
  message: string | null;
  startedAt: string | null;
  updatedAt: string | null;
}

export interface ServerStorageSettings {
  storageType: 'data_dir' | 's3';
  storageLastError: string | null;
  s3: ServerStorageS3Settings;
  migration: ServerStorageMigrationState;
}

export interface ServerRole {
  id: string;
  serverId: string;
  key: string;
  name: string;
  color: string | null;
  permissions: ServerPermission[];
  isDefault: boolean;
  isDeletable: boolean;
  /** Whether everybody may mention it, also without the permission to mention everyone. */
  mentionable?: boolean;
  position: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export type ServerRoleFormInput = {
  id: string;
  name: string;
  color: string | null;
  permissions?: ServerPermission[];
};

export interface ActiveMainPanel {
  type: 'text' | 'voice' | 'folder' | 'forum';
  channelId: string | null;
}

export type ModerationDeleteMode = 'none' | 'hours' | 'all';

export interface ModerationNotice {
  title: string;
  message: string;
  action: 'kick' | 'ban';
}
