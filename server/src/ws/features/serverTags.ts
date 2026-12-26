import { recordAudit } from '../../audit';
import {
  countInvites, createInvite, deleteInvite, getInvite, getJoinSettings, getMemberTag, getMemberTags, getServer, getTagSettings,
  setMemberTag, setTagSettings, type TagSettings
} from '../../models';
import { userHasPermission } from '../../permissions';
import { createRateLimit } from '../../rateLimit';
import { serverLookChanged } from '../../signals';
import { isTagEmoji, type MemberTag, readMemberTag, readTagText, type TagLook } from '../../tags';
import { type ClientConnection, connectionManager } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { nameProblem } from '../shared/automod';
import { getInviteProblem } from '../shared/joining';
import { MAX_INVITES_PER_MEMBER } from '../shared/limits';
import { getActiveServerId, requireServerPermission } from '../shared/permissionContext';
import { reply, replyError } from '../shared/reply';

const MAX_DESCRIPTION = 300;
const PROBLEM = 'You cannot change the tag of this server';
/** Everybody hears of a new tag. */
const changes = createRateLimit({ max: 10, windowMs: 60_000 });

/**
 * What members see of a tag. One of this server always looks the way it does now, and has no address: everybody here has
 * their own, and a wrong one could lead members away under the name of their own server.
 */
function shownTag(tag: MemberTag | null, serverId: string | null, { tag: own, showsForeign }: TagSettings): (TagLook & { server_id: string; address: string | null }) | null {
  if (tag?.server_id === serverId) return tag && own && { ...own, server_id: tag.server_id, address: null };
  return tag && showsForeign ? { text: tag.text, emoji: tag.emoji, server_id: tag.server_id, address: tag.address } : null;
}

async function describeTags() {
  const [serverId, settings] = [await getActiveServerId(), await getTagSettings()];
  const tags = (await getMemberTags()).flatMap(({ user_id, ...tag }) => {
    const shown = shownTag(tag, serverId, settings);
    return shown ? [{ user_id, ...shown }] : [];
  });
  return { shows_foreign: settings.showsForeign, tags };
}

const handleGetTags = async (client: ClientConnection) => {
  if (client.userId) reply(client, 'server_tags', await describeTags());
};

/** The app of a member sends the tag they chose, whenever it opens this server and when the choice changes. */
const handleWear = async (client: ClientConnection, payload: { tag?: unknown } | undefined) => {
  if (!client.userId) return;
  const { userId } = client;
  const wanted = payload?.tag ?? null;
  const tag = readMemberTag(wanted);
  const serverId = await getActiveServerId();
  let problem = wanted !== null && !tag ? 'This tag cannot be shown here' : null;
  // Admins chose the own one, but anybody can make up another.
  if (tag && tag.server_id !== serverId) problem = await nameProblem(tag.text, userId);
  const next = problem ? null : tag;
  if (JSON.stringify(next) !== JSON.stringify(await getMemberTag(userId))) {
    if (changes.claim(userId)) return reply(client, 'server_tag_worn', { problem: 'You changed your tag too often. Try again in a minute.' });
    await setMemberTag(userId, next);
    connectionManager.broadcastToAuthenticated({ type: 'server_tag_changed', payload: { user_id: userId, tag: shownTag(next, serverId, await getTagSettings()) } });
  }
  reply(client, 'server_tag_worn', { problem });
};

const inviteThatWorks = async (id: string | null) => {
  const invite = id ? await getInvite(id) : undefined;
  return invite && !await getInviteProblem(invite) ? invite : null;
};

async function sendSettings(client: ClientConnection) {
  const { tag, description, inviteId, showsForeign } = await getTagSettings();
  reply(client, 'tag_settings', {
    tag, description, may_join: !!await inviteThatWorks(inviteId), shows_foreign: showsForeign, join_mode: (await getJoinSettings()).mode
  });
}

const handleGetSettings = async (client: ClientConnection) => {
  if (await requireServerPermission(client, 'manage_server_settings', PROBLEM)) await sendSettings(client);
};

type Changes = { text?: unknown; emoji?: unknown; description?: unknown; may_join?: unknown; shows_foreign?: unknown };

const handleUpdateSettings = async (client: ClientConnection, payload: Changes | undefined) => {
  const context = await requireServerPermission(client, 'manage_server_settings', PROBLEM);
  if (!context) return;
  const { text, emoji = null, description = '', may_join, shows_foreign } = payload ?? {};
  if (typeof text !== 'string' || typeof description !== 'string' || typeof may_join !== 'boolean' || typeof shows_foreign !== 'boolean') return replyError(client, 'Invalid settings');
  const tagText = readTagText(text);
  if (text.trim() && !tagText) return replyError(client, 'A tag has 1 to 4 letters or digits');
  if (emoji !== null && !isTagEmoji(emoji)) return replyError(client, 'Choose one emoji');
  if (description.length > MAX_DESCRIPTION) return replyError(client, `The description can have at most ${MAX_DESCRIPTION} characters`);

  const before = await getTagSettings();
  const oldInvite = await inviteThatWorks(before.inviteId);
  const letsIn = may_join && !!tagText;
  let inviteId = letsIn ? oldInvite?.id ?? null : null;
  if (letsIn && !inviteId) {
    if (!userHasPermission(context.roles, 'create_invites')) return replyError(client, 'To let people join from the tag, you need the right to create invites');
    if (await countInvites(context.user.id) >= MAX_INVITES_PER_MEMBER) return replyError(client, 'You have too many invites. Revoke some of them first.');
    inviteId = (await createInvite({ creator_id: context.user.id, role_ids: [], max_uses: null, expires_at: null })).id;
  }
  const after: TagSettings = { tag: tagText ? { text: tagText, emoji } : null, description: description.trim(), inviteId, showsForeign: shows_foreign };
  await setTagSettings(after);
  // Nobody else knows its code, so it is of no use any more.
  if (before.inviteId && before.inviteId !== inviteId) await deleteInvite(before.inviteId);

  const describe = ({ tag, description: about, showsForeign }: TagSettings, open: boolean) =>
    ({ tag: tag && [tag.emoji, tag.text].filter(Boolean).join(' '), description: about, joinWithTag: open, tagsOfOtherServers: showsForeign });
  const [from, to] = [describe(before, !!oldInvite), describe(after, !!inviteId)];
  const changed = (Object.keys(to) as (keyof typeof to)[]).filter((key) => from[key] !== to[key]);
  if (changed.length) {
    const server = await getServer();
    await recordAudit({
      actorId: context.user.id, action: 'server.tag', targetType: 'server', targetId: context.serverId, targetName: server?.title,
      details: Object.fromEntries(changed.map((key) => [key, { from: from[key], to: to[key] }]))
    });
    // Apps remember the tag with the server, so that members can wear it on others.
    connectionManager.broadcastToAuthenticated({ type: 'server_state', payload: { server } });
    serverLookChanged.emit();
    connectionManager.broadcastToAuthenticated({ type: 'server_tags', payload: await describeTags() });
  }
  await sendSettings(client);
};

/** Message types this module answers. */
export const serverTagHandlers: HandlerMap = {
  get_server_tags: handleGetTags,
  wear_server_tag: handleWear,
  get_tag_settings: handleGetSettings,
  update_tag_settings: handleUpdateSettings
};
