// Shared by server and client, so that both agree on what somebody wants to hear about.

export type NotificationLevel = 'all' | 'mentions' | 'none';

/** What a member chose for a channel, or for the whole server without a channel. Null means like the server, or the default. */
export interface NotificationSetting {
  channel_id: string | null;
  level: NotificationLevel | null;
  suppress_everyone: boolean | null;
  /** When a mute ends, in milliseconds. 0 is for good, null is not muted. */
  muted_until: number | null;
}

type Mentions = { users: readonly string[]; roles: readonly string[]; everyone: boolean };
type Mentioning = { mentions?: Mentions | null };
type Mentioned = { id: string; role_ids?: readonly string[] | null };

/** Whether a message is meant for this member: by name, through one of their roles, or for everyone. */
export const mentionsUser = ({ mentions }: Mentioning, user: Mentioned | null | undefined): boolean => {
  if (!mentions || !user) return false;
  return mentions.everyone || mentions.users.includes(user.id) || mentions.roles.some((id) => user.role_ids?.includes(id));
};

export const isMuted = (setting: NotificationSetting | undefined, now: number): boolean =>
  setting?.muted_until === 0 || (!!setting?.muted_until && setting.muted_until > now);

/** What counts in a channel, from its own settings and those of the server. */
export const resolveNotifications = (settings: readonly NotificationSetting[], channelId: string, now: number) => {
  const server = settings.find((entry) => !entry.channel_id);
  const channel = settings.find((entry) => entry.channel_id === channelId);
  return {
    level: channel?.level ?? server?.level ?? 'all' as NotificationLevel,
    suppressEveryone: channel?.suppress_everyone ?? server?.suppress_everyone ?? false,
    muted: isMuted(server, now) || isMuted(channel, now)
  };
};

export const wantsNotification = (
  { mentions }: Mentioning,
  user: Mentioned | null | undefined,
  { level, suppressEveryone, muted }: ReturnType<typeof resolveNotifications>
): boolean => {
  if (muted || level === 'none') return false;
  if (level === 'all') return true;
  return mentionsUser({ mentions: suppressEveryone && mentions ? { ...mentions, everyone: false } : mentions }, user);
};

/** The next moment a mute ends, or null. */
export const nextUnmute = (settings: readonly NotificationSetting[], now: number): number | null => {
  const ends = settings.flatMap(({ muted_until }) => muted_until && muted_until > now ? [muted_until] : []);
  return ends.length ? Math.min(...ends) : null;
};
