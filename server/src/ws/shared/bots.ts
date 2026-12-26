import { deleteBot, getUserById, unfollowAllThreads } from '../../models';
import { cleanupUserAvatarReference } from '../../storage/userAvatarStorage';
import { getPersistedS3Config } from './storageConfig';

/** Whoever stole the token of a bot must not get more that way, such as secrets that outlive a new token. And only people have a say. */
const PEOPLE_ONLY = new Set([
  'submit_admin_key', 'create_privilege_key', 'create_webhook', 'reset_webhook_token', 'get_commands', 'use_command',
  'update_assistant_settings', 'update_tag_settings', 'wear_server_tag', 'create_bot', 'update_bot', 'reset_bot_token', 'delete_bot', 'get_bots',
  'poll_vote', 'set_event_interest', 'accept_rules', 'answer_questions', 'finish_step'
]);

/** Bots use the messages of clients, but have no private identity and so no private messages. */
export const mayBotUse = (type: unknown): boolean =>
  typeof type === 'string' && !type.startsWith('auth:') && !type.startsWith('dm:') && !PEOPLE_ONLY.has(type);

/** Forgets a bot with its token, commands and rights. The caller tells the clients and closes its connections. */
export async function removeBot(userId: string) {
  const user = await getUserById(userId);
  if (!user) return;
  await unfollowAllThreads(userId);
  if (!await deleteBot(userId)) return;
  await cleanupUserAvatarReference({
    userId,
    avatarUrl: user.avatar_url,
    avatarStorageProvider: user.avatar_storage_provider,
    avatarStorageKey: user.avatar_storage_key,
    avatarStorageName: user.avatar_storage_name,
    persistedS3Config: await getPersistedS3Config()
  }).catch((error) => console.warn('Could not remove the picture of a bot:', error));
}
