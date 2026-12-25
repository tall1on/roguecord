import type { Channel } from './types';

const compareChannels = (a: Channel, b: Channel) =>
  (a.category_id || '').localeCompare(b.category_id || '') || a.position - b.position || a.name.localeCompare(b.name);

export const sortChannels = (channels: unknown): Channel[] => Array.isArray(channels) ? [...channels as Channel[]].sort(compareChannels) : [];

/** The channels after a message about them, or null if it is about something else. */
export const channelsAfter = (channels: readonly Channel[], type: string, payload: any): Channel[] | null => {
  switch (type) {
    case 'channels_list':
    case 'channels_reordered': return sortChannels(payload.channels);
    case 'channel_created': return sortChannels([...channels.filter(({ id }) => id !== payload.channel.id), payload.channel]);
    case 'channel_deleted': return channels.filter(({ id }) => id !== payload.channel_id);
    default: return null;
  }
};
