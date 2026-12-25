import type { WelcomeSettings } from '../../community/settings';
import { DEFAULT_WELCOME_MESSAGE } from '../../community/settings';
import {
  addMemberSteps,
  createMessage,
  getOrCreateSystemUser,
  getServer,
  questionsSettings,
  rulesSettings,
  welcomeSettings,
  type MemberStep
} from '../../models';
import { escapeMarkup } from './automod';
import { publishMessage } from './publish';

/** What members have to do who join now, as far as the server asks for something. */
export async function addNewcomerSteps(userId: string): Promise<void> {
  const steps: MemberStep[] = [];
  if ((await rulesSettings.load()).enabled) steps.push('rules');
  if ((await questionsSettings.load()).enabled) steps.push('questions');
  if ((await welcomeSettings.load()).window_enabled) steps.push('welcome');
  if (steps.length) await addMemberSteps(userId, steps);
}

/** Names are only text, whatever they contain. */
export const fillWelcomeMessage = ({ message }: Pick<WelcomeSettings, 'message'>, names: { user: string; server: string }): string =>
  (message ?? DEFAULT_WELCOME_MESSAGE).replace(/\{(user|server)\}/g, (_, name: 'user' | 'server') => escapeMarkup(names[name]));

export async function postWelcome(username: string): Promise<void> {
  const server = await getServer();
  const settings = await welcomeSettings.load();
  if (!server?.welcomeChannelId || !settings.message_enabled) return;
  const content = fillWelcomeMessage(settings, { user: username, server: server.title || server.name });
  await publishMessage(await createMessage(server.welcomeChannelId, (await getOrCreateSystemUser()).id, content));
}
