import crypto from 'node:crypto';
import { invalidateAccess } from '../access';
import { db, prisma } from '../db';
import { sqlStore } from '../sql';
import { dbAll, dbGet, dbRun } from './store';
import { createUser, type User } from './users';

export interface Bot {
  user_id: string;
  token_hash: string;
  /** Who made its token. */
  owner_id: string;
  created_at: number;
  last_used_at: number | null;
}

export type BotCommandOptionType = 'string' | 'integer' | 'number' | 'boolean' | 'user' | 'channel' | 'role';
export type BotCommandOption = { name: string; description: string; type: BotCommandOptionType; required: boolean };
export type BotCommand = { name: string; description: string; options: BotCommandOption[] };

export const getBot = (userId: string) => dbGet<Bot>('SELECT * FROM bots WHERE user_id = ?', [userId]);
export const getBots = () => dbAll<Bot & { commands: number }>(
  'SELECT b.*, (SELECT COUNT(*) FROM bot_commands c WHERE c.bot_id = b.user_id) AS commands FROM bots b ORDER BY b.created_at, b.rowid');

/** The key only has to be unique: nothing can sign with it, so nobody can sign in with it. */
export const createBot = async (name: string, tokenHash: string, ownerId: string): Promise<User> => {
  const id = crypto.randomUUID();
  const user = await createUser(name, `bot:${id}`, null, null, null, null, null, null, null, id);
  await dbRun('UPDATE users SET is_bot = 1 WHERE id = ?', [id]);
  await dbRun('INSERT INTO bots (user_id, token_hash, owner_id, created_at) VALUES (?, ?, ?, ?)', [id, tokenHash, ownerId, Date.now()]);
  return { ...user, is_bot: 1 };
};

export const setBotToken = (userId: string, tokenHash: string, ownerId: string) =>
  dbRun('UPDATE bots SET token_hash = ?, owner_id = ? WHERE user_id = ?', [tokenHash, ownerId, userId]);

export const markBotUsed = (userId: string) => dbRun('UPDATE bots SET last_used_at = ? WHERE user_id = ?', [Date.now(), userId]);

const OF_USER = ['user_server_roles', 'member_timeouts', 'channel_read_states', 'mention_recipients', 'notification_settings', 'voice_restrictions', 'voice_whisper_blocks', 'member_steps'];

/**
 * Removes a bot with its token, commands and rights. The account itself only stays, hidden, if something still names it,
 * such as its messages. Returns whether it is gone.
 */
export const deleteBot = async (userId: string): Promise<boolean> => {
  await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    await store.run('DELETE FROM bots WHERE user_id = ?', [userId]);
    await store.run('DELETE FROM bot_commands WHERE bot_id = ?', [userId]);
    await store.run("DELETE FROM channel_permission_overrides WHERE subject_type = 'member' AND subject_id = ?", [userId]);
    for (const table of OF_USER) await store.run(`DELETE FROM ${table} WHERE user_id = ?`, [userId]);
    await store.run("UPDATE users SET role = 'system' WHERE id = ? AND is_bot = 1", [userId]);
    await store.run(`DELETE FROM users WHERE id = ? AND is_bot = 1
      AND NOT EXISTS (SELECT 1 FROM messages WHERE user_id = users.id)
      AND NOT EXISTS (SELECT 1 FROM message_reactions WHERE user_id = users.id)
      AND NOT EXISTS (SELECT 1 FROM folder_channel_files WHERE uploader_user_id = users.id)
      AND NOT EXISTS (SELECT 1 FROM ban_rules WHERE users.id IN (target_user_id, moderator_user_id))
      AND NOT EXISTS (SELECT 1 FROM moderation_actions WHERE users.id IN (target_user_id, moderator_user_id))`, [userId]);
  });
  invalidateAccess();
  return !await dbGet('SELECT id FROM users WHERE id = ?', [userId]);
};

type CommandRow = { bot_id: string; name: string; description: string; options: string };
const toCommand = ({ name, description, options }: CommandRow): BotCommand => ({ name, description, options: JSON.parse(options) });

/** Replaces all commands of a bot. */
export const setBotCommands = (botId: string, commands: BotCommand[]) => prisma.$transaction(async (tx) => {
  const store = sqlStore(tx);
  await store.run('DELETE FROM bot_commands WHERE bot_id = ?', [botId]);
  for (const [position, { name, description, options }] of commands.entries()) {
    await store.run('INSERT INTO bot_commands (bot_id, name, description, options, position) VALUES (?, ?, ?, ?, ?)',
      [botId, name, description, JSON.stringify(options), position]);
  }
});

export const getBotCommand = async (botId: string, name: string): Promise<BotCommand | undefined> => {
  const row = await dbGet<CommandRow>('SELECT * FROM bot_commands WHERE bot_id = ? AND name = ?', [botId, name]);
  return row && toCommand(row);
};

export const getBotCommands = async (): Promise<Array<BotCommand & { bot_id: string }>> =>
  (await db.all<CommandRow>('SELECT * FROM bot_commands ORDER BY name, bot_id')).map((row) => ({ bot_id: row.bot_id, ...toCommand(row) }));
