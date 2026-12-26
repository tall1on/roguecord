import type { Thread } from './models/threads';

/** Lets parts of the server react to a change without the part that makes it knowing about them. */
export function signal<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    on(listener: (value: T) => void) { listeners.add(listener); },
    emit(value: T) { for (const listener of listeners) listener(value); }
  };
}

/** The read channels, notification settings or presence of a member, by id. */
export const memberStateChanged = signal<string>();
/** What the server relays for private messages. */
export const inboxSettingsChanged = signal<void>();
/** The name or icon of the server. */
export const serverLookChanged = signal<void>();
/** Members started or stopped to follow a thread. */
export const threadFollowed = signal<{ thread: Thread; userIds: string[]; following: boolean }>();
