import crypto from 'node:crypto';
import { type AccessSnapshot, getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { compileAutomod } from '../../automod/engine';
import { AUTOMOD_LIMITS as LIMITS, type AutomodRule, HIDDEN_CHANNEL } from '../../automod/rules';
import { isAutomodKind, isRecord, readConfig, readIds, readInteger, readText } from '../../automod/validate';
import { COMMUNITY_LIMITS, type RaidSettings } from '../../community/settings';
import { MAX_MESSAGE_LENGTH } from '../../messageText';
import { deleteAutomodRule, getAutomodRules, raidSettings, saveAutomodRule } from '../../models';
import { ALL_USERS_ROLE_KEY, resolveChannelPermissions, userHasPermission } from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { automodChanged, getAutomod } from '../shared/automod';
import { mergeChannelIds } from '../shared/chosenChannels';
import { requestIdOf, sendError, sendTo } from '../shared/moderation';
import { requireServerPermission } from '../shared/permissionContext';
import { isPaused, restartCounting, setPause } from '../shared/raids';
import { changes } from '../shared/settingsAudit';

type Context = NonNullable<Awaited<ReturnType<typeof requireServerPermission>>>;

const requireAutomod = (client: ClientConnection) => requireServerPermission(client, 'manage_automod', 'You cannot manage AutoMod on this server');

/** Channels that everybody can see, among those that this member can see. */
const publicChannels = (access: AccessSnapshot, userId: string): string[] => {
  const roles = access.roles.filter(({ key }) => key === ALL_USERS_ROLE_KEY);
  return access.visibleChannels(userId)
    .filter((channel) => resolveChannelPermissions({ userId: '', roles, channel, overrides: access.overrides }).has('view_channel')).map(({ id }) => id);
};

async function sendSettings(client: ClientConnection, context: Context, payload: any, more: object = {}) {
  const access = await getAccess();
  const sees = (id: string) => access.can(context.user.id, id, 'view_channel');
  const show = (id: string | null) => !id || !access.channel(id) ? null : sees(id) ? id : HIDDEN_CHANNEL;
  const raid = await raidSettings.load();
  sendTo(client, 'automod_settings', {
    rules: (await getAutomodRules()).map((rule) => ({
      ...rule, alert_channel_id: show(rule.alert_channel_id), exempt_channel_ids: rule.exempt_channel_ids.filter(sees),
      exempt_role_ids: rule.exempt_role_ids.filter((id) => access.roles.some((role) => role.id === id))
    })),
    raid: { ...raid, alert_channel_id: show(raid.alert_channel_id), paused_until: isPaused(raid) ? raid.paused_until : null },
    public_channel_ids: publicChannels(access, context.user.id),
    can_time_out: userHasPermission(context.roles, 'timeout_members'),
    request_id: requestIdOf(payload),
    ...more
  });
}

const handleGet = async (client: ClientConnection, payload: any) => {
  const context = await requireAutomod(client);
  if (context) await sendSettings(client, context, payload);
};

/** The channel for alerts, or undefined if somebody chose one that they cannot see. */
const readAlertChannel = (access: AccessSnapshot, userId: string, value: unknown, before: string | null): string | null | undefined => {
  if (value === null || value === undefined) return null;
  if (value === HIDDEN_CHANNEL) return before;
  return typeof value === 'string' && access.can(userId, value, 'view_channel') && access.channel(value)?.type === 'text' ? value : undefined;
};

function readRule(context: Context, access: AccessSnapshot, value: unknown, before: AutomodRule | undefined): AutomodRule | string {
  if (!isRecord(value)) return 'Invalid rule';
  const kind = before?.kind ?? value.kind;
  if (!isAutomodKind(kind) || (value.kind !== undefined && value.kind !== kind)) return 'Invalid rule';
  const name = readText(value.name, LIMITS.name);
  if (!name) return `The rule needs a name with up to ${LIMITS.name} characters`;
  const config = readConfig(kind, value.config);
  if (typeof config === 'string') return config;
  const message = readText(value.message ?? '', LIMITS.message);
  if (message === undefined) return `The message for members can have up to ${LIMITS.message} characters`;
  const roleIds = readIds(value.exempt_role_ids ?? [], LIMITS.exempt);
  const channelIds = readIds(value.exempt_channel_ids ?? [], LIMITS.exempt);
  if (!roleIds || !channelIds) return `Up to ${LIMITS.exempt} roles and channels can be left out`;
  const alertChannel = readAlertChannel(access, context.user.id, value.alert_channel_id, before?.alert_channel_id ?? null);
  if (alertChannel === undefined) return 'Choose a text channel for alerts';
  const timeout = value.timeout_seconds ?? null;
  if (timeout !== null && readInteger(timeout, LIMITS.minTimeout, LIMITS.maxTimeout) === undefined) return 'Timeouts can last from one minute to 28 days';
  if (timeout !== null && !userHasPermission(context.roles, 'timeout_members')) return 'You cannot save a rule with a timeout, because you may not time out members yourself';
  const block = value.block === true;
  if (!block && !alertChannel && timeout === null) return 'Choose at least one thing that happens';
  return {
    id: before?.id ?? crypto.randomUUID(), name, enabled: value.enabled === true,
    exempt_role_ids: roleIds.filter((id) => access.roles.some((role) => role.id === id)),
    exempt_channel_ids: mergeChannelIds(access, context.user.id, channelIds, before?.exempt_channel_ids ?? []),
    block, alert_channel_id: alertChannel, timeout_seconds: timeout as number | null, message: message || null, kind, config
  } as AutomodRule;
}

const charactersOf = (rule: AutomodRule): number => rule.kind === 'words' ? [...rule.config.words, ...rule.config.allowed].reduce((sum, word) => sum + word.length, 0) : 0;

const describeRule = (rule: AutomodRule | undefined) => rule ? {
  name: rule.name, enabled: rule.enabled, block: rule.block, alertChannel: rule.alert_channel_id, timeoutSeconds: rule.timeout_seconds, message: rule.message
} : {};

/** What a rule looks for can be long, and words that nobody should read are part of it. So the log only says that it changed. */
const describeChange = (before: AutomodRule | undefined, after: AutomodRule) => ({
  ...changes(describeRule(before), describeRule(after)),
  ...(before && JSON.stringify(before.config) !== JSON.stringify(after.config) ? { contentChanged: true } : {}),
  ...(before && JSON.stringify([before.exempt_role_ids, before.exempt_channel_ids]) !== JSON.stringify([after.exempt_role_ids, after.exempt_channel_ids])
    ? { exceptionsChanged: true } : {})
});

/** Limits and hidden channels are compared with what is stored, so two changes at once have to wait for each other. */
let saving: Promise<unknown> = Promise.resolve();
const inTurn = (work: () => Promise<unknown>): Promise<unknown> => saving = saving.then(work, work);

const handleSave = async (client: ClientConnection, payload: any) => {
  const context = await requireAutomod(client);
  if (!context) return;
  await inTurn(async () => {
    const rules = await getAutomodRules();
    const sent = payload?.rule;
    const before = isRecord(sent) && sent.id !== undefined ? rules.find(({ id }) => id === sent.id) : undefined;
    if (isRecord(sent) && sent.id !== undefined && !before) return sendError(client, 'This rule does not exist any more');
    const rule = readRule(context, await getAccess(), sent, before);
    if (typeof rule === 'string') return sendError(client, rule);
    const others = rules.filter(({ id }) => id !== rule.id);
    if (others.length >= LIMITS.rules) return sendError(client, `There can be up to ${LIMITS.rules} rules`);
    if ([...others, rule].reduce((sum, entry) => sum + charactersOf(entry), 0) > LIMITS.characters) return sendError(client, 'The lists of all rules together are too long');
    await saveAutomodRule(rule);
    automodChanged();
    const details = describeChange(before, rule);
    if (Object.keys(details).length) await recordAudit({
      actorId: context.user.id, action: before ? 'automod.update' : 'automod.create', targetType: 'server', targetId: rule.id, targetName: rule.name, details
    });
    await sendSettings(client, context, payload, { saved_id: rule.id });
  });
};

const handleDelete = async (client: ClientConnection, payload: any) => {
  const context = await requireAutomod(client);
  if (!context) return;
  const rule = (await getAutomodRules()).find(({ id }) => id === payload?.id);
  if (!rule || !await deleteAutomodRule(rule.id)) return sendError(client, 'This rule does not exist any more');
  automodChanged();
  await recordAudit({ actorId: context.user.id, action: 'automod.delete', targetType: 'server', targetId: rule.id, targetName: rule.name });
  await sendSettings(client, context, payload);
};

/** Says what would happen to a text: with one rule as somebody is just writing it, or with all that are on. */
const handleTest = async (client: ClientConnection, payload: any) => {
  const context = await requireAutomod(client);
  if (!context) return;
  const content = payload?.content;
  if (typeof content !== 'string' || content.length > MAX_MESSAGE_LENGTH) return sendError(client, `The text can have up to ${MAX_MESSAGE_LENGTH} characters`);
  let automod = await getAutomod();
  if (payload.rule !== undefined) {
    const config = isRecord(payload.rule) && isAutomodKind(payload.rule.kind) ? readConfig(payload.rule.kind, payload.rule.config) : 'Invalid rule';
    if (typeof config === 'string') return sendError(client, config);
    automod = compileAutomod([{
      id: '', name: '', enabled: true, exempt_role_ids: [], exempt_channel_ids: [], block: true, alert_channel_id: null, timeout_seconds: null, message: null,
      kind: payload.rule.kind, config
    } as AutomodRule]);
  }
  sendTo(client, 'automod_test', {
    request_id: requestIdOf(payload),
    hits: automod.check({ content }, () => true).map(({ rule, reason, found }) => ({
      rule_id: rule.id, name: rule.name, reason, found, block: rule.block, alert: rule.alert_channel_id !== null, timeout_seconds: rule.timeout_seconds
    }))
  });
};

const handleSaveRaid = async (client: ClientConnection, payload: any) => {
  const context = await requireAutomod(client);
  if (!context) return;
  const raid = isRecord(payload?.raid) ? payload.raid : {};
  const access = await getAccess();
  const before = await raidSettings.load();
  const members = readInteger(raid.members, 1, COMMUNITY_LIMITS.raidMembers);
  const seconds = readInteger(raid.seconds, 1, COMMUNITY_LIMITS.raidSeconds);
  if (members === undefined || seconds === undefined) {
    return sendError(client, `The limit can be 1 to ${COMMUNITY_LIMITS.raidMembers} members within up to ${COMMUNITY_LIMITS.raidSeconds / 60} minutes`);
  }
  const pause_minutes = readInteger(raid.pause_minutes, 1, COMMUNITY_LIMITS.pauseMinutes);
  if (pause_minutes === undefined) return sendError(client, 'Joining can be paused for one minute to 7 days');
  if (raid.reaction !== 'alert' && raid.reaction !== 'pause') return sendError(client, 'Invalid reaction');
  const alert_channel_id = readAlertChannel(access, context.user.id, raid.alert_channel_id, before.alert_channel_id);
  if (alert_channel_id === undefined) return sendError(client, 'Choose a text channel for alerts');
  const enabled = raid.enabled === true;
  if (enabled && raid.reaction === 'alert' && !alert_channel_id) return sendError(client, 'Choose a channel for the alert');

  const after: RaidSettings = { enabled, members, seconds, reaction: raid.reaction, pause_minutes, alert_channel_id, paused_until: raidSettings.current.paused_until };
  const details = changes(before, after);
  await raidSettings.save(after);
  if (Object.keys(details).length) restartCounting();
  if (Object.keys(details).length) await recordAudit({ actorId: context.user.id, action: 'raid.update', targetType: 'server', targetId: context.serverId, details });
  await sendSettings(client, context, payload);
};

const handlePause = async (client: ClientConnection, payload: any) => {
  const context = await requireAutomod(client);
  if (!context) return;
  const minutes = payload?.minutes === null ? null : readInteger(payload?.minutes, 1, COMMUNITY_LIMITS.pauseMinutes);
  if (minutes === undefined) return sendError(client, 'Joining can be paused for one minute to 7 days');
  const wasPaused = isPaused(await raidSettings.load());
  const until = minutes === null ? null : Date.now() + minutes * 60_000;
  await setPause(until);
  if (until || wasPaused) await recordAudit({
    actorId: context.user.id, action: until ? 'raid.pause' : 'raid.resume', targetType: 'server', targetId: context.serverId, details: until ? { until } : {}
  });
  await sendSettings(client, context, payload);
};

/** Message types this module answers. */
export const automodHandlers: HandlerMap = {
  get_automod: handleGet,
  save_automod_rule: handleSave,
  delete_automod_rule: handleDelete,
  test_automod: handleTest,
  save_raid_settings: handleSaveRaid,
  pause_joining: handlePause
};
