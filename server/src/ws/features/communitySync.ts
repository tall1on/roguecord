import { WebSocket } from 'ws';
import { type AccessSnapshot, getAccess } from '../../access';
import type { CommunityState } from '../../community/settings';
import { getMemberProgress, type MemberProgress, questionsSettings, raidSettings, rulesSettings, welcomeSettings } from '../../models';
import { connectionManager, type ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { isPaused, joiningPauseChanged } from '../shared/raids';

/** What each client was told last. */
const told = new WeakMap<ClientConnection, string>();

async function describeCommunity(access: AccessSnapshot, userId: string, progress: MemberProgress | undefined): Promise<CommunityState> {
  const [rules, { enabled, questions }, welcome, raid] = [
    await rulesSettings.load(), await questionsSettings.load(), await welcomeSettings.load(), await raidSettings.load()];
  const sees = (channelId: string) => access.can(userId, channelId, 'view_channel');
  const channels = welcome.channels.filter(({ id }) => sees(id));
  const { steps, answers } = progress ?? { steps: new Set(), answers: [] };
  return {
    rules: rules.enabled && access.mustAcceptRules(userId) ? { version: rules.version, rules: rules.rules } : null,
    questions: enabled ? {
      pending: steps.has('questions'),
      questions: questions.map((question) => ({
        ...question, choices: question.choices.map((choice) => ({ ...choice, channel_ids: choice.channel_ids.filter(sees) }))
      })),
      answers
    } : null,
    welcome: welcome.window_enabled && steps.has('welcome') && (welcome.description || channels.length)
      ? { description: welcome.description, channels } : null,
    ...(access.serverPermissions(userId).has('manage_automod') ? { joining_paused_until: isPaused(raid) ? raid.paused_until : null } : {})
  };
}

async function tell(clients: readonly ClientConnection[], access: AccessSnapshot, first = false) {
  const { enabled } = await questionsSettings.load();
  const progress = clients.length && (enabled || (await welcomeSettings.load()).window_enabled)
    ? await getMemberProgress([...new Set(clients.flatMap(({ userId }) => userId ?? []))]) : new Map<string, MemberProgress>();
  for (const client of clients) {
    const { userId } = client;
    if (!userId) continue;
    const state = JSON.stringify(await describeCommunity(access, userId, progress.get(userId)));
    if (client.userId !== userId || client.ws.readyState !== WebSocket.OPEN || (!first && told.get(client) === state)) continue;
    told.set(client, state);
    client.ws.send(`{"type":"community_state","payload":${state}}`);
  }
}

/** Tells everybody who asked once what changed for them: their steps, the settings, and which channels they can see. */
export const syncAllCommunity = async (): Promise<void> =>
  tell([...connectionManager.getClients()].filter((client) => told.has(client)), await getAccess());

joiningPauseChanged.on(() => { void syncAllCommunity().catch((error) => console.error('Could not announce a pause:', error)); });

/** Message types this module answers. */
export const communitySyncHandlers: HandlerMap = {
  get_community_state: async (client) => { if (client.userId) await tell([client], await getAccess(), true); }
};
