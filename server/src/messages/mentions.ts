import { getAccess } from '../access';
import { findMentions, parseMessageText } from '../messageText';
import { getMessageMentions, type MessageMentions, setMessageMentions } from '../models/mentions';
import { dbAll } from '../models/store';
import { followThread, reopenForFollowers } from '../models/threads';
import { ALL_USERS_ROLE_KEY } from '../permissions';
import { findThread } from '../threadIndex';
import { connectionManager } from '../ws/connectionManager';

type StoredMessage = { id: string; channel_id: string; user_id: string; content: string };

/** What a webhook may mention, which the program that uses it decides per message. */
export type MentionLimits = {
  /** Whose rights count for everyone, here and roles. The account of webhooks has none. */
  ownerId: string;
  everyone: boolean;
  /** True allows all, a list only these. */
  users: true | string[];
  roles: true | string[];
};

const allows = (allowed: true | string[], id: string) => allowed === true || allowed.includes(id);

const nobody = (): MessageMentions => ({ users: [], roles: [], everyone: false });

/**
 * Decides whom a message really mentions and who is notified. Everyone, here and roles that not everybody may mention
 * need a permission; without it they are only text. Nobody is mentioned who cannot see the channel.
 */
const resolveMentions = async (message: StoredMessage, limits?: MentionLimits): Promise<{ mentions: MessageMentions; recipients: string[] }> => {
  const found = findMentions(parseMessageText(message.content));
  if (!found.users.size && !found.roles.size && !found.everyone && !found.here) return { mentions: nobody(), recipients: [] };

  const access = await getAccess();
  const accounts = await dbAll<{ id: string; own: number }>("SELECT id, COALESCE(role, '') IN ('system', 'bot') AS own FROM users");
  // The server's own accounts repeat names and feeds of others.
  if (!limits && accounts.find(({ id }) => id === message.user_id)?.own) return { mentions: nobody(), recipients: [] };

  const members = accounts.filter(({ id, own }) => !own && access.can(id, message.channel_id, 'view_channel')).map(({ id }) => id);
  const mayMentionAll = access.can(limits?.ownerId ?? message.user_id, message.channel_id, 'mention_everyone');
  const roles = !found.roles.size ? [] : (await dbAll<{ id: string; key: string; mentionable: number }>(
    'SELECT id, key, mentionable FROM server_roles WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify([...found.roles])]))
    .filter(({ key, mentionable }) => key !== ALL_USERS_ROLE_KEY && (mayMentionAll || mentionable)).map(({ id }) => id)
    .filter((id) => !limits || allows(limits.roles, id));
  const users = members.filter((id) => found.users.has(id) && (!limits || allows(limits.users, id)));
  const everyone = mayMentionAll && (!limits || limits.everyone) && (found.everyone || found.here);

  const named = new Set(users);
  const connected = new Set(everyone && !found.everyone ? connectionManager.getOnlineUserIds() : []);
  // Everybody in a thread are those who follow it.
  const thread = findThread(message.channel_id);
  const recipients = members.filter((id) => id !== message.user_id && (
    named.has(id) || (everyone && (found.everyone || connected.has(id)) && (!thread || thread.followers.has(id))) || (roles.length && access.rolesOf(id).some((role) => roles.includes(role.id)))
  ));
  return { mentions: { users, roles, everyone }, recipients };
};

/** For a new message: stores its mentions, so that they count as unread for whom it notifies. In a thread, they and the author follow it from now on. */
export const announceMentions = async (message: StoredMessage, limits?: MentionLimits): Promise<MessageMentions> => {
  const { mentions, recipients } = await resolveMentions(message, limits);
  if (mentions.users.length || mentions.roles.length || mentions.everyone) await setMessageMentions(message, mentions, recipients, true);
  // After that, because following marks everything before as read for those who were not notified.
  if (findThread(message.channel_id)) {
    await reopenForFollowers(message.channel_id);
    await followThread(message.channel_id, [message.user_id, ...recipients]);
  }
  return mentions;
};

/** For a message with a new text: changes what it shows, but does not notify anybody again. */
export const updateMentions = async (message: StoredMessage): Promise<MessageMentions> => {
  const { mentions, recipients } = await resolveMentions(message);
  const before = (await getMessageMentions([message.id])).get(message.id)!;
  if ([before, mentions].some(({ users, roles, everyone }) => users.length || roles.length || everyone)) {
    await setMessageMentions(message, mentions, recipients, false);
  }
  return mentions;
};
