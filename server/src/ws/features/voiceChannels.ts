import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { rooms } from '../../mediasoup';
import { createTemporaryChannel, deleteChannel, getChannelById, getTemporaryChannels, updateVoiceChannel } from '../../models';
import type { ServerPermission } from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import { requireChannelPermission } from '../shared/channelAccess';
import { deleteStoredFiles } from '../shared/files';
import { closingChannels, MAX_PASSWORD_LENGTH } from '../shared/voiceAdmission';
import { getPendingRoomJoinCount, onCallEnded } from '../shared/voiceRooms';
import { syncAccess } from './accessSync';

const MAX_USER_LIMIT = 99;
const MIN_BITRATE = 8;
const MAX_BITRATE = 384;
const MAX_NAME_LENGTH = 64;
const MAX_TEMPORARY_PER_MEMBER = 2;
const MAX_TEMPORARY = 50;
/** How long a temporary channel stays without anybody in it, and longer after a restart, when everybody has to come back. */
const EMPTY_MS = 30_000;
const EMPTY_AFTER_START_MS = 90_000;

const sendError = (client: ClientConnection, message: string) => client.ws.send(JSON.stringify({ type: 'error', payload: { message } }));

const isUserLimit = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_USER_LIMIT;

/** A new password, null for none, or undefined if this is not one. */
const readPassword = (value: unknown): string | null | undefined => {
  if (value === null || value === '' || value === undefined) return null;
  return typeof value === 'string' && value.length <= MAX_PASSWORD_LENGTH ? value : undefined;
};

const handleUpdateVoiceChannel = async (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!(await requireChannelPermission(client, channelId, 'manage_channels', 'Insufficient permissions to edit this channel'))) return;
  const channel = await getChannelById(channelId);
  if (channel?.type !== 'voice' && channel?.type !== 'drive') return sendError(client, 'Voice channel not found');

  const { user_limit, audio_bitrate } = payload;
  if (!isUserLimit(user_limit)) return sendError(client, `The user limit has to be 0 to ${MAX_USER_LIMIT}`);
  if (audio_bitrate !== null && !(Number.isInteger(audio_bitrate) && audio_bitrate >= MIN_BITRATE && audio_bitrate <= MAX_BITRATE)) {
    return sendError(client, `The audio quality has to be ${MIN_BITRATE} to ${MAX_BITRATE} kbit/s`);
  }
  // Without the field, the password stays as it is.
  const password = 'password' in payload ? readPassword(payload.password) : undefined;
  if ('password' in payload && password === undefined) return sendError(client, `The password can have up to ${MAX_PASSWORD_LENGTH} characters`);

  await updateVoiceChannel(channelId, { user_limit, audio_bitrate, password });
  await syncAccess();
  client.ws.send(JSON.stringify({ type: 'voice_channel_updated', payload: { channel_id: channelId } }));
  await recordAudit({
    actorId: client.userId, action: 'channel.update', targetType: 'channel', targetId: channelId, targetName: channel.name,
    details: {
      ...(user_limit !== channel.user_limit ? { user_limit: [channel.user_limit, user_limit] } : {}),
      ...(audio_bitrate !== channel.audio_bitrate ? { audio_bitrate: [channel.audio_bitrate, audio_bitrate] } : {}),
      ...(password === undefined ? {} : { password: password ? 'set' : 'removed' })
    }
  });
};

// --- Temporary channels ---

const timers = new Map<string, NodeJS.Timeout>();
/** Creations in progress, so that many requests at once do not get around the limits. */
const creating = new Map<string, number>();

const inUse = (channelId: string) => !!rooms.get(channelId)?.peers.size || getPendingRoomJoinCount(channelId) > 0;

/** Deletes a temporary channel if nobody is in it. */
export async function deleteIfEmpty(channelId: string): Promise<void> {
  const channel = await getChannelById(channelId);
  if (!channel?.temporary_owner_id || inUse(channelId) || closingChannels.has(channelId)) return;
  closingChannels.add(channelId);
  try {
    void deleteStoredFiles(await deleteChannel(channelId));
    await syncAccess();
  } finally {
    closingChannels.delete(channelId);
  }
}

function scheduleDeletion(channelId: string, delay: number) {
  clearTimeout(timers.get(channelId));
  const timer = setTimeout(() => {
    timers.delete(channelId);
    deleteIfEmpty(channelId).catch((error) => console.error('Could not delete a temporary channel:', error));
  }, delay);
  timer.unref();
  timers.set(channelId, timer);
}

onCallEnded((channelId) => scheduleDeletion(channelId, EMPTY_MS));

/** Temporary channels do not outlive a restart, unless somebody comes back. */
export const startTemporaryChannels = async (): Promise<void> => {
  for (const { id } of await getTemporaryChannels()) scheduleDeletion(id, EMPTY_AFTER_START_MS);
};

const handleCreateTemporary = async (client: ClientConnection, payload: any) => {
  const { userId } = client;
  if (!userId) return;
  const categoryId = typeof payload?.category_id === 'string' ? payload.category_id : null;
  const name = typeof payload?.name === 'string' ? payload.name.trim().replace(/\s+/g, ' ') : '';
  const access = await getAccess();
  const granted = access.categoryPermissions(userId, categoryId);
  if (categoryId && (!granted.has('view_channel') || !access.categories.some(({ id }) => id === categoryId))) return sendError(client, 'Category not found');
  if (!granted.has('create_temporary_channels')) return sendError(client, 'You cannot create temporary channels here');
  if (!name || name.length > MAX_NAME_LENGTH) return sendError(client, `The name has to have 1 to ${MAX_NAME_LENGTH} characters`);
  if (!isUserLimit(payload.user_limit ?? 0)) return sendError(client, `The user limit has to be 0 to ${MAX_USER_LIMIT}`);
  const password = readPassword(payload.password);
  if (password === undefined) return sendError(client, `The password can have up to ${MAX_PASSWORD_LENGTH} characters`);

  const temporary = access.channels.filter(({ temporary_owner_id }) => temporary_owner_id);
  const pending = [...creating.values()].reduce((sum, count) => sum + count, 0);
  const own = temporary.filter(({ temporary_owner_id }) => temporary_owner_id === userId).length + (creating.get(userId) ?? 0);
  if (own >= MAX_TEMPORARY_PER_MEMBER) return sendError(client, `You can have ${MAX_TEMPORARY_PER_MEMBER} temporary channels at a time`);
  if (temporary.length + pending >= MAX_TEMPORARY) return sendError(client, 'There are too many temporary channels right now');

  creating.set(userId, (creating.get(userId) ?? 0) + 1);
  try {
    // Managing one's own channel comes with creating it. Everything else is as in the category.
    const allow: ServerPermission[] = ['view_channel', 'manage_channels', 'connect'];
    const channel = await createTemporaryChannel({ ownerId: userId, categoryId, name, user_limit: payload.user_limit ?? 0, password, allow });
    scheduleDeletion(channel.id, EMPTY_MS);
    await syncAccess();
    client.ws.send(JSON.stringify({ type: 'temporary_channel_created', payload: { channel_id: channel.id } }));
    await recordAudit({
      actorId: userId, action: 'channel.create', targetType: 'channel', targetId: channel.id, targetName: name, details: { type: 'voice', temporary: true }
    });
  } finally {
    const left = (creating.get(userId) ?? 1) - 1;
    if (left > 0) creating.set(userId, left);
    else creating.delete(userId);
  }
};

/** Message types this module answers. */
export const voiceChannelHandlers: HandlerMap = {
  update_voice_channel: handleUpdateVoiceChannel,
  create_temporary_channel: handleCreateTemporary
};
