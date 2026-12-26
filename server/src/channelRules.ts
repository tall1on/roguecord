import { isMuted, type NotificationSetting } from './notificationRules';
import type { ServerPermission } from './permissions';

// Shared by server and client, so that both treat channels and their threads the same way.

/** What there is to choose from for a new channel. Threads are made in another way. */
export const CREATABLE_CHANNEL_TYPES = ['text', 'voice', 'rss', 'folder', 'drive', 'forum'] as const;
export type ChannelType = (typeof CREATABLE_CHANNEL_TYPES)[number] | 'thread';

/** Whether a channel has messages of its own. Those of a forum are in its posts, which are threads. */
export const hasMessages = (type: string | undefined): boolean => type === 'text' || type === 'rss' || type === 'thread';
/** Whether threads can be started in a channel. */
export const hasThreads = (type: string | undefined): boolean => type === 'text' || type === 'forum';

/** Whether members can start polls there. News of feeds stay among themselves. */
export const canHavePolls = (type: string | undefined): boolean => type === 'text' || type === 'thread';

/** After how many minutes without a message a thread is archived. */
export const AUTO_ARCHIVE_MINUTES = [60, 1440, 4320, 10080];
export const DEFAULT_AUTO_ARCHIVE_MINUTES = 4320;

export const MAX_THREAD_NAME = 100;
export const MAX_FORUM_TAGS = 20;
export const MAX_TAG_NAME = 20;
export const MAX_TAGS_PER_POST = 5;
export const MAX_PINNED_POSTS = 5;

const THREAD_PERMISSIONS: ServerPermission[] = [
  'view_channel', 'read_message_history', 'attach_files', 'embed_links', 'add_reactions', 'mention_everyone', 'manage_messages', 'bypass_slowmode',
  'send_messages_in_threads', 'manage_threads', 'create_polls'
];

/**
 * What somebody may do in a thread, from what they may do in its channel. There is nothing else that decides about
 * threads. Rights about the channel itself, such as to manage it, mean nothing in a thread.
 */
export function threadPermissions(channel: { has(permission: ServerPermission): boolean }, thread: { locked: boolean }): Set<ServerPermission> {
  const granted = new Set(THREAD_PERMISSIONS.filter((permission) => channel.has(permission)));
  if (thread.locked && !granted.has('manage_threads')) {
    for (const permission of ['send_messages_in_threads', 'attach_files', 'add_reactions', 'create_polls'] as const) granted.delete(permission);
  }
  if (granted.has('send_messages_in_threads')) granted.add('send_messages');
  return granted;
}

/** The notification settings with those of a thread in them: its own, and for the rest those of its channel. */
export function withThreadSettings(settings: readonly NotificationSetting[], threadId: string, channelId: string, now: number): readonly NotificationSetting[] {
  const channel = settings.find((entry) => entry.channel_id === channelId);
  if (!channel) return settings;
  const own = settings.find((entry) => entry.channel_id === threadId);
  const muted = [own, channel].filter((entry) => isMuted(entry, now));
  return [{
    channel_id: threadId,
    level: own?.level ?? channel.level,
    suppress_everyone: own?.suppress_everyone ?? channel.suppress_everyone,
    muted_until: muted[0]?.muted_until ?? null
  }, ...settings.filter((entry) => entry !== own)];
}
