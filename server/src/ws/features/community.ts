import { getAccess } from '../../access';
import { createAttemptLimit } from '../../attemptLimit';
import { choicesOf, choosableProblem, readAnswers } from '../../community/onboarding';
import { finishMemberStep, getMemberProgress, questionsSettings, rulesSettings, saveAnswers } from '../../models';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { broadcastSerializedUserUpdate, getResolvedUser } from '../shared/members';
import { sendError, sendTo } from '../shared/moderation';
import { syncAccess } from './accessSync';
import { syncAllCommunity } from './communitySync';

const handleAcceptRules = async (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const { version } = await rulesSettings.load();
  if (payload?.version !== version) return sendError(client, 'The rules have changed. Read them again');
  await finishMemberStep(client.userId, 'rules');
  await syncAccess();
  sendTo(client, 'step_finished', { step: 'rules' });
};

/** Members choose their roles as often as they like, but everybody hears of each change. */
const changes = createAttemptLimit({ max: 10, windowMs: 60_000 });
/** One after the other, because each answer depends on the one before. */
const answering = new Set<string>();

const handleAnswerQuestions = async (client: ClientConnection, payload: any) => {
  const { userId } = client;
  if (!userId) return;
  const { enabled, questions } = await questionsSettings.load();
  if (!enabled) return sendError(client, 'This server has no questions');
  const access = await getAccess();
  if (access.timeoutOf(userId)) return sendError(client, 'You are timed out');
  if (access.isLimited(userId)) return sendError(client, 'Accept the rules of this server first');
  const answers = readAnswers(questions, payload?.choice_ids);
  if (typeof answers === 'string') return sendError(client, answers);
  if (answering.has(userId)) return sendError(client, 'Your last answers are still being saved');
  if (!changes.start(userId)) return sendError(client, 'You changed your answers too often. Try again in a minute');

  answering.add(userId);
  try {
    const before = new Set((await getMemberProgress([userId])).get(userId)!.answers);
    const rolesOf = (chosen: ReadonlySet<string>) => new Set(choicesOf(questions).filter(({ id }) => chosen.has(id)).flatMap(({ role_ids }) => role_ids));
    const wanted = rolesOf(new Set(answers));
    const own = new Set(access.rolesOf(userId).map(({ id }) => id));
    const add = access.roles.filter(({ id }) => wanted.has(id) && !own.has(id));
    const remove = [...rolesOf(before)].filter((id) => own.has(id) && !wanted.has(id));
    // The rights of a role can have changed since it was put into a question.
    const problem = add.map((role) => choosableProblem(role, access)).find((entry) => entry !== null);
    if (problem) return sendError(client, `${problem}. Tell an admin of this server`);
    await saveAnswers(userId, answers, { add: add.map(({ id }) => id), remove });
    if (add.length || remove.length) {
      await broadcastSerializedUserUpdate(await getResolvedUser(userId));
      await syncAccess();
    } else await syncAllCommunity();
  } finally {
    answering.delete(userId);
  }
  sendTo(client, 'step_finished', { step: 'questions' });
};

/** Closes the welcome, or skips questions that nobody has to answer. */
const handleFinishStep = async (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const step = payload?.step;
  if (step !== 'welcome' && step !== 'questions') return sendError(client, 'Invalid step');
  if (step === 'questions' && (await questionsSettings.load()).questions.some(({ required }) => required)) return sendError(client, 'These questions need an answer');
  await finishMemberStep(client.userId, step);
  await syncAllCommunity();
  sendTo(client, 'step_finished', { step });
};

/** Message types this module answers. */
export const communityHandlers: HandlerMap = {
  accept_rules: handleAcceptRules,
  answer_questions: handleAnswerQuestions,
  finish_step: handleFinishStep
};
