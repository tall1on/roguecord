import { type AccessSnapshot, getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { type Automod, compileAutomod, type Hit } from '../../automod/engine';
import type { AutomodRule } from '../../automod/rules';
import { fingerprint, RecentPosts } from '../../automod/spam';
import { db } from '../../db';
import { addMessageFilter, type MessageDraft } from '../../messages/filters';
import { createMessage, getAutomodRules, getOrCreateAutomodUser, setMemberTimeout } from '../../models';
import { findThread } from '../../threadIndex';
import { syncAccess } from '../features/accessSync';
import { publishMessage } from './publish';

let compiled: Promise<Automod> | null = null;

/** The rules that are on, ready to use. */
export const getAutomod = (): Promise<Automod> => {
  const loading = compiled ??= getAutomodRules().then((rules) => compileAutomod(rules.filter(({ enabled }) => enabled)));
  loading.catch(() => { if (compiled === loading) compiled = null; });
  return loading;
};
/** Call after every change of the rules. */
export const automodChanged = (): void => { compiled = null; };

/** Rules know channels. What is said in a thread counts as said in its channel. */
const placeOf = (channelId: string): string => findThread(channelId)?.parent_id ?? channelId;

/** Which rules count for a member. Without a channel it is about their name. */
export const rulesFor = (access: AccessSnapshot, userId: string, channelId?: string) => {
  const roles = new Set(access.rolesOf(userId).map(({ id }) => id));
  const place = channelId && placeOf(channelId);
  return (rule: AutomodRule): boolean => !(place && rule.exempt_channel_ids.includes(place)) && !rule.exempt_role_ids.some((id) => roles.has(id));
};

const ALERT_EVERY_MS = 15_000;
const ALERTS_PER_MINUTE = 30;
const MAX_ALERT_TEXT = 1500;
const lastAlerts = new Map<string, number>();
let alertTimes: number[] = [];

/** Nobody can fill the alert channel: one alert per member and rule in a while, and not too many together. */
function mayAlert(key: string, now = Date.now()): boolean {
  for (const [other, at] of lastAlerts) if (at <= now - ALERT_EVERY_MS) lastAlerts.delete(other);
  alertTimes = alertTimes.filter((at) => at > now - 60_000);
  if (lastAlerts.has(key) || alertTimes.length >= ALERTS_PER_MINUTE) return false;
  lastAlerts.set(key, now);
  alertTimes.push(now);
  return true;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/g;
/** Text of somebody else, shown as it is within a message. */
export const escapeMarkup = (text: string): string => text.replace(/\s+/g, ' ').replace(PUNCTUATION, '\\$&');

/** Posts as AutoMod, if the channel still exists. */
export async function postAlert(channelId: string, content: string): Promise<void> {
  if ((await getAccess()).channel(channelId)?.type !== 'text') return;
  await publishMessage(await createMessage(channelId, (await getOrCreateAutomodUser()).id, content));
}

/** Whether everybody who reads the alerts can see the channel that they are about. */
async function knownToReaders(access: AccessSnapshot, alertChannelId: string, channelId: string): Promise<boolean> {
  if (alertChannelId === channelId) return true;
  const members = await db.all<{ id: string }>('SELECT id FROM users');
  return members.every(({ id }) => !access.can(id, alertChannelId, 'view_channel') || access.can(id, channelId, 'view_channel'));
}

const SPANS: [number, string][] = [[86_400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
export const formatSeconds = (seconds: number): string => {
  const [length, name] = SPANS.find(([span]) => seconds % span === 0)!;
  return `${seconds / length} ${name}${seconds === length ? '' : 's'}`;
};

async function alert(access: AccessSnapshot, channelId: string, hits: readonly Hit[], draft: MessageDraft, done: string): Promise<void> {
  if (!mayAlert(`${draft.userId} ${hits[0]!.rule.id}`)) return;
  const known = await knownToReaders(access, channelId, draft.channelId);
  const names = hits.map(({ rule }) => `**${escapeMarkup(rule.name)}**`).join(', ');
  const text = [draft.content, ...draft.fileNames].filter(Boolean).join('\n');
  const shown = (text.length > MAX_ALERT_TEXT ? `${text.slice(0, MAX_ALERT_TEXT)}…` : text).replace(/`{3,}/g, (run) => [...run].join('\u200b'));
  await postAlert(channelId, `<@${draft.userId}> wrote something against ${names} in ${known ? `<#${draft.channelId}>` : 'a channel that not everybody here can see'}. ${done}.${
    known ? `\n\`\`\`\n${shown}\n\`\`\`` : ''}`);
}

async function timeOut(access: AccessSnapshot, userId: string, seconds: number, hit: Hit): Promise<void> {
  const until = Date.now() + seconds * 1000;
  if ((access.timeoutOf(userId)?.until ?? 0) >= until) return;
  const reason = `AutoMod: ${hit.rule.name}`;
  const { id } = await getOrCreateAutomodUser();
  await setMemberTimeout({ user_id: userId, until, reason, moderator_user_id: id });
  const target = await db.get<{ username: string }>('SELECT username FROM users WHERE id = ?', [userId]);
  await recordAudit({ actorId: id, action: 'member.timeout', targetType: 'member', targetId: userId, targetName: target?.username, reason, details: { until } });
  await syncAccess();
}

/** Does what the rules ask for. A problem with that never lets a message through or stops one. */
async function react(access: AccessSnapshot, hits: readonly Hit[], draft: MessageDraft, blocked: boolean): Promise<void> {
  const [longest] = hits.filter(({ rule }) => rule.timeout_seconds).sort((a, b) => b.rule.timeout_seconds! - a.rule.timeout_seconds!);
  const done = [blocked ? 'It was blocked' : draft.isEdit ? 'The change was not blocked' : 'It was not blocked',
    longest && `they are in a timeout for ${formatSeconds(longest.rule.timeout_seconds!)}`].filter(Boolean).join(' and ');
  if (longest) await timeOut(access, draft.userId, longest.rule.timeout_seconds!, longest);
  for (const channelId of new Set(hits.map(({ rule }) => rule.alert_channel_id))) {
    if (channelId) await alert(access, channelId, hits.filter(({ rule }) => rule.alert_channel_id === channelId), draft, done);
  }
}

const recent = new RecentPosts();

/** Bots and webhooks were let in on purpose and repeat texts of others. All webhooks also share one account, so one would count for all. */
const isProgram = async (userId: string): Promise<boolean> =>
  !!await db.get("SELECT id FROM users WHERE id = ? AND (is_bot = 1 OR role IN ('system', 'bot'))", [userId]);

addMessageFilter(async (draft) => {
  const automod = await getAutomod();
  if (!automod.rules.length) return null;
  const access = await getAccess();
  if (access.can(draft.userId, draft.channelId, 'manage_messages') || await isProgram(draft.userId)) return null;
  const posts = draft.isEdit || !automod.keepMs ? undefined
    : recent.add(draft.userId, { at: Date.now(), channelId: placeOf(draft.channelId), text: fingerprint(draft.content) }, automod.keepMs);
  const hits = automod.check({ content: draft.content, fileNames: draft.fileNames, posts }, rulesFor(access, draft.userId, draft.channelId));
  if (!hits.length) return null;
  const blocking = hits.find(({ rule }) => rule.block);
  await react(access, hits, draft, !!blocking).catch((error) => console.error('AutoMod could not react:', error));
  return blocking?.reason ?? null;
});

/** Why a name cannot be used, or null. Members who manage messages may call themselves what they want. */
export async function nameProblem(name: string, userId?: string): Promise<string | null> {
  const automod = await getAutomod();
  if (!automod.checksNames) return null;
  const access = userId ? await getAccess() : null;
  if (userId && access!.serverPermissions(userId).has('manage_messages')) return null;
  return automod.checkName(name, userId ? rulesFor(access!, userId) : () => true)?.reason ?? null;
}
