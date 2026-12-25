import crypto from 'node:crypto';
import { type AccessSnapshot, getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { isRecord, readIds, readText } from '../../automod/validate';
import { choicesOf, choosableProblem } from '../../community/onboarding';
import { type Choice, COMMUNITY_LIMITS as LIMITS, DEFAULT_WELCOME_MESSAGE, type Question, type RecommendedChannel } from '../../community/settings';
import { askEverybodyForRules, forgetAnswersExcept, forgetMemberStep, questionsSettings, rulesSettings, welcomeSettings } from '../../models';
import { canGrantRole, userHasPermission } from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { mergeChannelIds, mergeChannels } from '../shared/chosenChannels';
import { requestIdOf, sendError, sendTo } from '../shared/moderation';
import { requireServerPermission } from '../shared/permissionContext';
import { changes } from '../shared/settingsAudit';
import { syncAccess } from './accessSync';
import { syncAllCommunity } from './communitySync';

type Context = NonNullable<Awaited<ReturnType<typeof requireServerPermission>>>;

const requireSettings = (client: ClientConnection) => requireServerPermission(client, 'manage_server_settings', 'You cannot change the settings of this server');
const audit = (context: Context, action: string, details: Record<string, unknown> = {}) =>
  recordAudit({ actorId: context.user.id, action, targetType: 'server', targetId: context.serverId, details });

/* Rules */

const sendRules = async (client: ClientConnection, payload: any) =>
  sendTo(client, 'rules_settings', { ...await rulesSettings.load(), request_id: requestIdOf(payload) });

const handleGetRules = async (client: ClientConnection, payload: any) => { if (await requireSettings(client)) await sendRules(client, payload); };

const handleSaveRules = async (client: ClientConnection, payload: any) => {
  const context = await requireSettings(client);
  if (!context) return;
  const texts = Array.isArray(payload?.rules) && payload.rules.length <= LIMITS.rules
    ? payload.rules.map((rule: unknown) => readText(rule, LIMITS.ruleLength)) as (string | undefined)[] : null;
  if (!texts || texts.includes(undefined)) return sendError(client, `There can be up to ${LIMITS.rules} rules with ${LIMITS.ruleLength} characters each`);
  const rules = texts.filter((rule): rule is string => !!rule);
  const enabled = payload.enabled === true;
  if (enabled && !rules.length) return sendError(client, 'Write at least one rule');

  const before = await rulesSettings.load();
  const changed = JSON.stringify(rules) !== JSON.stringify(before.rules);
  await rulesSettings.save({ enabled, rules, version: before.version + Number(changed) });
  if (before.enabled && !enabled) await forgetMemberStep('rules');
  if (changed || enabled !== before.enabled) {
    await audit(context, 'community.rules', { ...changes({ enabled: before.enabled }, { enabled }), ...(changed ? { textChanged: true } : {}) });
  }
  await syncAccess();
  await sendRules(client, payload);
};

const handleAskAgain = async (client: ClientConnection, payload: any) => {
  const context = await requireSettings(client);
  if (!context) return;
  if (!(await rulesSettings.load()).enabled) return sendError(client, 'Turn on the rules first');
  await askEverybodyForRules(context.user.id);
  await audit(context, 'community.ask_again');
  await syncAccess();
  sendTo(client, 'rules_asked_again', { request_id: requestIdOf(payload) });
};

/* Questions */

const sendQuestions = async (client: ClientConnection, context: Context, payload: any) => {
  const access = await getAccess();
  const { enabled, questions } = await questionsSettings.load();
  const sees = (id: string) => access.can(context.user.id, id, 'view_channel');
  sendTo(client, 'questions_settings', {
    enabled,
    questions: questions.map((question) => ({
      ...question, choices: question.choices.map((choice) => ({
        ...choice, role_ids: choice.role_ids.filter((id) => access.roles.some((role) => role.id === id)), channel_ids: choice.channel_ids.filter(sees)
      }))
    })),
    // Why a role cannot be part of a choice, or null.
    roles: Object.fromEntries(access.roles.map((role) => [role.id, roleProblem(context, access, role.id)])),
    request_id: requestIdOf(payload)
  });
};

function roleProblem(context: Context, access: AccessSnapshot, roleId: string): string | null {
  const role = access.roles.find(({ id }) => id === roleId);
  if (!role) return 'One of these roles does not exist any more';
  const problem = choosableProblem(role, access);
  if (problem) return problem;
  return userHasPermission(context.roles, 'manage_roles') && canGrantRole(context.roles, role) ? null : `You cannot give the role ${role.name} to members yourself`;
}

/** The questions somebody sent, or what is wrong with them. Only ids that existed before are kept. */
function readQuestions(context: Context, access: AccessSnapshot, value: unknown, before: readonly Question[]): Question[] | string {
  if (!Array.isArray(value) || value.length > LIMITS.questions) return `There can be up to ${LIMITS.questions} questions`;
  const choicesBefore = choicesOf(before);
  const usedIds = new Set<string>();
  const keepId = (id: unknown, known: readonly { id: string }[]): string => {
    const kept = typeof id === 'string' && !usedIds.has(id) && known.some((entry) => entry.id === id) ? id : crypto.randomUUID();
    usedIds.add(kept);
    return kept;
  };
  const questions: Question[] = [];
  for (const entry of value) {
    const title = isRecord(entry) ? readText(entry.title, LIMITS.title) : undefined;
    if (!isRecord(entry) || !title) return `Every question needs a text with up to ${LIMITS.title} characters`;
    if (!Array.isArray(entry.choices) || !entry.choices.length || entry.choices.length > LIMITS.choices) return `“${title}” needs 1 to ${LIMITS.choices} answers`;
    const choices: Choice[] = [];
    for (const choice of entry.choices) {
      const label = isRecord(choice) ? readText(choice.label, LIMITS.label) : undefined;
      if (!isRecord(choice) || !label) return `Every answer of “${title}” needs a text with up to ${LIMITS.label} characters`;
      const description = readText(choice.description ?? '', LIMITS.choiceDescription);
      if (description === undefined) return `The description of “${label}” can have up to ${LIMITS.choiceDescription} characters`;
      const roleIds = readIds(choice.role_ids ?? [], LIMITS.perChoice);
      const channelIds = readIds(choice.channel_ids ?? [], LIMITS.perChoice);
      if (!roleIds || !channelIds) return `“${label}” can have up to ${LIMITS.perChoice} roles and ${LIMITS.perChoice} channels`;
      const problem = roleIds.map((id) => roleProblem(context, access, id)).find((found) => found !== null);
      if (problem) return problem;
      const id = keepId(choice.id, choicesBefore);
      choices.push({
        id, label, description, role_ids: roleIds,
        channel_ids: mergeChannelIds(access, context.user.id, channelIds, choicesBefore.find((old) => old.id === id)?.channel_ids ?? [])
      });
    }
    questions.push({ id: keepId(entry.id, before), title, multiple: entry.multiple === true, required: entry.required === true, choices });
  }
  return questions;
}

const handleGetQuestions = async (client: ClientConnection, payload: any) => {
  const context = await requireSettings(client);
  if (context) await sendQuestions(client, context, payload);
};

const handleSaveQuestions = async (client: ClientConnection, payload: any) => {
  const context = await requireSettings(client);
  if (!context) return;
  const access = await getAccess();
  const before = await questionsSettings.load();
  const questions = readQuestions(context, access, payload?.questions, before.questions);
  if (typeof questions === 'string') return sendError(client, questions);
  const enabled = payload.enabled === true;
  if (enabled && !questions.length) return sendError(client, 'Add at least one question');

  await questionsSettings.save({ enabled, questions });
  if (before.enabled && !enabled) await forgetMemberStep('questions');
  await forgetAnswersExcept(choicesOf(questions).map(({ id }) => id));
  const changed = JSON.stringify(questions) !== JSON.stringify(before.questions);
  if (changed || enabled !== before.enabled) {
    const roleNames = [...new Set(choicesOf(questions).flatMap(({ role_ids }) => role_ids))].map((id) => access.roles.find((role) => role.id === id)!.name);
    await audit(context, 'community.questions', {
      ...changes({ enabled: before.enabled }, { enabled }), ...(changed ? { questions: questions.map(({ title }) => title), roles: roleNames } : {})
    });
  }
  await syncAllCommunity();
  await sendQuestions(client, context, payload);
};

/* Welcome */

const sendWelcome = async (client: ClientConnection, context: Context, payload: any) => {
  const access = await getAccess();
  const settings = await welcomeSettings.load();
  sendTo(client, 'welcome_settings', {
    ...settings, channels: settings.channels.filter(({ id }) => access.can(context.user.id, id, 'view_channel')), request_id: requestIdOf(payload)
  });
};

const handleGetWelcome = async (client: ClientConnection, payload: any) => {
  const context = await requireSettings(client);
  if (context) await sendWelcome(client, context, payload);
};

const readRecommended = (value: unknown): RecommendedChannel[] | null => {
  if (!Array.isArray(value) || value.length > LIMITS.channels) return null;
  const channels = new Map<string, RecommendedChannel>();
  for (const entry of value) {
    const [id] = (isRecord(entry) && readIds([entry.id], 1)) || [];
    const description = isRecord(entry) ? readText(entry.description ?? '', LIMITS.channelDescription) : undefined;
    if (!id || description === undefined) return null;
    channels.set(id, { id, description });
  }
  return [...channels.values()];
};

const handleSaveWelcome = async (client: ClientConnection, payload: any) => {
  const context = await requireSettings(client);
  if (!context) return;
  const message = readText(payload?.message ?? '', LIMITS.message);
  if (message === undefined) return sendError(client, `The welcome message can have up to ${LIMITS.message} characters`);
  const description = readText(payload.description ?? '', LIMITS.description);
  if (description === undefined) return sendError(client, `The description can have up to ${LIMITS.description} characters`);
  const sent = readRecommended(payload.channels ?? []);
  if (!sent) return sendError(client, `There can be up to ${LIMITS.channels} channels with descriptions of up to ${LIMITS.channelDescription} characters`);

  const access = await getAccess();
  const before = await welcomeSettings.load();
  const channels = mergeChannels(access, context.user.id, sent, before.channels, ({ id }) => id);
  const window_enabled = payload.window_enabled === true;
  if (window_enabled && !description && !channels.length) return sendError(client, 'Write a description or choose a channel for the welcome window');
  const after = {
    message_enabled: payload.message_enabled !== false, message: message && message !== DEFAULT_WELCOME_MESSAGE ? message : null,
    window_enabled, description, channels
  };
  await welcomeSettings.save(after);
  if (before.window_enabled && !window_enabled) await forgetMemberStep('welcome');
  const { channels: channelsBefore, ...textsBefore } = before;
  const { channels: channelsAfter, ...textsAfter } = after;
  const details = {
    ...changes(textsBefore, textsAfter), ...(JSON.stringify(channelsBefore) === JSON.stringify(channelsAfter) ? {} : { channelsChanged: true })
  };
  if (Object.keys(details).length) await audit(context, 'community.welcome', details);
  await syncAllCommunity();
  await sendWelcome(client, context, payload);
};

/** Message types this module answers. */
export const communitySettingsHandlers: HandlerMap = {
  get_rules_settings: handleGetRules,
  save_rules_settings: handleSaveRules,
  ask_rules_again: handleAskAgain,
  get_questions_settings: handleGetQuestions,
  save_questions_settings: handleSaveQuestions,
  get_welcome_settings: handleGetWelcome,
  save_welcome_settings: handleSaveWelcome
};
