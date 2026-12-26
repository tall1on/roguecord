import { invalidateAccess } from '../access';
import { db, prisma } from '../db';
import { sqlStore } from '../sql';

/** What a new member still has to do. Without having accepted the rules they can only read, see `mustAcceptRules` in access.ts. */
export type MemberStep = 'rules' | 'questions' | 'welcome';

export const addMemberSteps = async (userId: string, steps: readonly MemberStep[]): Promise<void> => {
  for (const step of steps) await db.run('INSERT OR IGNORE INTO member_steps (user_id, step, created_at) VALUES (?, ?, ?)', [userId, step, Date.now()]);
  if (steps.includes('rules')) invalidateAccess();
};

export type MemberProgress = { steps: Set<MemberStep>; answers: string[] };

/** What each of these members still has to do, and what they chose. */
export const getMemberProgress = async (userIds: readonly string[]): Promise<Map<string, MemberProgress>> => {
  const result = new Map<string, MemberProgress>(userIds.map((id) => [id, { steps: new Set(), answers: [] }]));
  const ids = [JSON.stringify(userIds)];
  for (const { user_id, step } of await db.all<{ user_id: string; step: MemberStep }>(
    'SELECT user_id, step FROM member_steps WHERE user_id IN (SELECT value FROM json_each(?))', ids)) result.get(user_id)!.steps.add(step);
  for (const { user_id, choice_id } of await db.all<{ user_id: string; choice_id: string }>(
    'SELECT user_id, choice_id FROM onboarding_answers WHERE user_id IN (SELECT value FROM json_each(?)) ORDER BY choice_id', ids)) result.get(user_id)!.answers.push(choice_id);
  return result;
};

/** False if it was already done. */
export const finishMemberStep = async (userId: string, step: MemberStep): Promise<boolean> => {
  const done = await db.run('DELETE FROM member_steps WHERE user_id = ? AND step = ?', [userId, step]) > 0;
  if (done && step === 'rules') invalidateAccess();
  return done;
};

/** Nobody has to do this any more. */
export const forgetMemberStep = async (step: MemberStep): Promise<void> => {
  await db.run('DELETE FROM member_steps WHERE step = ?', [step]);
  if (step === 'rules') invalidateAccess();
};

/** Everybody but one member has to accept the rules, whether they did before or not. */
export const askEverybodyForRules = async (exceptUserId: string): Promise<void> => {
  await db.run(`INSERT OR IGNORE INTO member_steps (user_id, step, created_at)
    SELECT id, 'rules', ? FROM users WHERE id <> ? AND is_bot = 0 AND COALESCE(role, '') NOT IN ('system', 'bot')`, [Date.now(), exceptUserId]);
  invalidateAccess();
};

/** Stores what somebody chose and changes only these roles, so that others who change their roles at the same time are not undone. */
export const saveAnswers = async (userId: string, choiceIds: readonly string[], roles: { add: readonly string[]; remove: readonly string[] }): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    await store.run('DELETE FROM onboarding_answers WHERE user_id = ?', [userId]);
    for (const id of choiceIds) await store.run('INSERT OR IGNORE INTO onboarding_answers (user_id, choice_id) VALUES (?, ?)', [userId, id]);
    for (const id of roles.remove) await store.run('DELETE FROM user_server_roles WHERE user_id = ? AND server_role_id = ?', [userId, id]);
    for (const id of roles.add) {
      await store.run('INSERT OR IGNORE INTO user_server_roles (user_id, server_role_id) SELECT ?, id FROM server_roles WHERE id = ?', [userId, id]);
    }
    await store.run("DELETE FROM member_steps WHERE user_id = ? AND step = 'questions'", [userId]);
  });
  if (roles.add.length || roles.remove.length) invalidateAccess();
};

/** After choices were deleted. The members keep the roles. */
export const forgetAnswersExcept = async (choiceIds: readonly string[]): Promise<void> => {
  await db.run('DELETE FROM onboarding_answers WHERE choice_id NOT IN (SELECT value FROM json_each(?))', [JSON.stringify(choiceIds)]);
};
