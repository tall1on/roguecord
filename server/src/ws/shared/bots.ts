import { deleteBot, getUserById } from '../../models';
import { cleanupUserAvatarReference } from '../../storage/userAvatarStorage';
import { getPersistedS3Config } from './storageConfig';

/** Whoever stole the token of a bot must not get more that way, such as secrets that outlive a new token. */
const PEOPLE_ONLY = new Set([
  'submit_admin_key', 'create_privilege_key', 'create_webhook', 'reset_webhook_token', 'get_commands', 'use_command',
  'create_bot', 'update_bot', 'reset_bot_token', 'delete_bot', 'get_bots'
]);

/** Bots use the messages of clients, but have no private identity and so no private messages. */
export const mayBotUse = (type: unknown): boolean =>
  typeof type === 'string' && !type.startsWith('auth:') && !type.startsWith('dm:') && !PEOPLE_ONLY.has(type);

/** Forgets a bot with its token, commands and rights. The caller tells the clients and closes its connections. */
export async function removeBot(userId: string) {
  const user = await getUserById(userId);
  if (!user || !await deleteBot(userId)) return;
  await cleanupUserAvatarReference({
    userId,
    avatarUrl: user.avatar_url,
    avatarStorageProvider: user.avatar_storage_provider,
    avatarStorageKey: user.avatar_storage_key,
    avatarStorageName: user.avatar_storage_name,
    persistedS3Config: await getPersistedS3Config()
  }).catch((error) => console.warn('Could not remove the picture of a bot:', error));
}
