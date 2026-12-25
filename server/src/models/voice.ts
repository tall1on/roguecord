import { randomUUID } from 'node:crypto';
import { invalidateAccess } from '../access';
import { db, prisma } from '../db';
import type { ServerPermission } from '../permissions';
import { hashSecret, verifySecret } from '../secrets';
import { getNextChannelPosition, type Channel } from './channels';

/** What voice channels have in addition. Channels are sent to clients with all of these. */
export interface VoiceChannelFields {
  /** 0 is no limit. */
  user_limit?: number;
  /** kbit/s. Null is the best quality. */
  audio_bitrate?: number | null;
  has_password?: number;
  /** Who made this temporary channel. Null for all others. */
  temporary_owner_id?: string | null;
  /** Set on the AFK channel only: minutes without activity until somebody is moved there. */
  afk_minutes?: number | null;
}

export async function updateVoiceChannel(channelId: string, settings: {
  user_limit: number;
  audio_bitrate: number | null;
  /** Undefined keeps the password, null removes it. */
  password?: string | null;
}): Promise<void> {
  const { user_limit, audio_bitrate, password } = settings;
  const hash = password ? await hashSecret(password) : null;
  await prisma.$transaction(async (tx) => {
    // Deleted meanwhile: do not leave a password behind.
    const { count } = await tx.channels.updateMany({
      where: { id: channelId },
      data: { user_limit, audio_bitrate, ...(password === undefined ? {} : { has_password: hash ? 1 : 0 }) }
    });
    if (!count || password === undefined) return;
    await tx.voice_channel_passwords.deleteMany({ where: { channel_id: channelId } });
    if (hash) await tx.voice_channel_passwords.create({ data: { channel_id: channelId, hash } });
  });
  invalidateAccess();
}

export async function checkVoicePassword(channelId: string, password: string): Promise<boolean> {
  const stored = await prisma.voice_channel_passwords.findUnique({ where: { channel_id: channelId } });
  // A channel that says it has a password but lost it stays closed.
  return !!stored && verifySecret(password, stored.hash);
}

/** Makes one channel the AFK channel, or none. */
export async function setAfkChannel(channelId: string | null, minutes: number): Promise<void> {
  await prisma.$transaction([
    prisma.channels.updateMany({ where: { afk_minutes: { not: null } }, data: { afk_minutes: null } }),
    ...(channelId ? [prisma.channels.updateMany({ where: { id: channelId, type: 'voice' }, data: { afk_minutes: minutes } })] : [])
  ]);
  invalidateAccess();
}

/** Creates the channel with everything it needs at once, so that nobody gets in before the password is set. */
export async function createTemporaryChannel(input: {
  ownerId: string;
  categoryId: string | null;
  name: string;
  user_limit: number;
  password: string | null;
  /** What the owner may do in it in addition. */
  allow: ServerPermission[];
}): Promise<Channel> {
  const id = randomUUID();
  const hash = input.password ? await hashSecret(input.password) : null;
  const position = await getNextChannelPosition(input.categoryId);
  const [channel] = await prisma.$transaction([
    prisma.channels.create({ data: {
      id, category_id: input.categoryId, name: input.name, type: 'voice', position,
      user_limit: input.user_limit, has_password: hash ? 1 : 0, temporary_owner_id: input.ownerId
    } }),
    prisma.channel_permission_overrides.create({ data: {
      target_type: 'channel', target_id: id, subject_type: 'member', subject_id: input.ownerId, allow: JSON.stringify(input.allow)
    } }),
    ...(hash ? [prisma.voice_channel_passwords.create({ data: { channel_id: id, hash } })] : [])
  ]);
  invalidateAccess();
  return channel as Channel;
}

export const getTemporaryChannels = (): Promise<Channel[]> =>
  db.all<Channel>('SELECT * FROM channels WHERE temporary_owner_id IS NOT NULL');

// --- Muted and deafened by others ---

export type VoiceRestrictionKind = 'mute' | 'deafen';
export type VoiceRestriction = { user_id: string; /** Empty for the whole server. */ channel_id: string; kind: VoiceRestrictionKind };

export const getVoiceRestrictions = (userId: string): Promise<VoiceRestriction[]> =>
  db.all<VoiceRestriction>('SELECT user_id, channel_id, kind FROM voice_restrictions WHERE user_id = ?', [userId]);

export const addVoiceRestriction = async (restriction: VoiceRestriction, actorId: string): Promise<void> => {
  await db.run('INSERT OR IGNORE INTO voice_restrictions (user_id, channel_id, kind, actor_id) VALUES (?, ?, ?, ?)',
    [restriction.user_id, restriction.channel_id, restriction.kind, actorId]);
};

export const removeVoiceRestriction = async ({ user_id, channel_id, kind }: VoiceRestriction): Promise<void> => {
  await db.run('DELETE FROM voice_restrictions WHERE user_id = ? AND channel_id = ? AND kind = ?', [user_id, channel_id, kind]);
};

// --- Whispering ---

export const getWhisperBlocks = async (userId: string): Promise<string[]> =>
  (await db.all<{ blocked_user_id: string }>('SELECT blocked_user_id FROM voice_whisper_blocks WHERE user_id = ?', [userId]))
    .map(({ blocked_user_id }) => blocked_user_id);

export const setWhisperBlock = async (userId: string, blockedUserId: string, blocked: boolean): Promise<void> => {
  await db.run(blocked
    ? 'INSERT OR IGNORE INTO voice_whisper_blocks (user_id, blocked_user_id) VALUES (?, ?)'
    : 'DELETE FROM voice_whisper_blocks WHERE user_id = ? AND blocked_user_id = ?', [userId, blockedUserId]);
};
