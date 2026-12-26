import type { AccessSnapshot } from '../../access';

/**
 * Channels that a setting names, after somebody edited it. Those that they cannot see stay as they are, without a word
 * about them, and channels that are gone are left out.
 */
export function mergeChannels<T>(access: AccessSnapshot, userId: string, sent: readonly T[], before: readonly T[], idOf: (entry: T) => string): T[] {
  const sees = (entry: T) => access.can(userId, idOf(entry), 'view_channel');
  return [...sent.filter(sees), ...before.filter((entry) => access.channel(idOf(entry)) && !sees(entry))];
}

export const mergeChannelIds = (access: AccessSnapshot, userId: string, sent: readonly string[], before: readonly string[]): string[] =>
  mergeChannels(access, userId, sent, before, (id) => id);
