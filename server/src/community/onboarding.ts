import type { AccessRole, AccessSnapshot } from '../access';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  getRolePosition,
  isAdminRoleKey,
  isAllUsersRoleKey,
  resolveRolePermissions,
  SERVER_PERMISSION_METADATA,
  type ServerPermission
} from '../permissions';
import type { Choice, Question } from './settings';

/** Everybody can take the roles of a choice, so they may only hold what is meant for everybody. */
const HARMLESS = new Set<ServerPermission>([...DEFAULT_MEMBER_PERMISSIONS, 'create_temporary_channels']);
/** Who has one of these can only act on members with lower roles. */
const RANKED: ServerPermission[] = [
  'manage_roles', 'kick_members', 'ban_members', 'timeout_members', 'manage_nicknames', 'mute_members', 'deafen_members', 'move_members'
];

const labelOf = (permission: ServerPermission) => SERVER_PERMISSION_METADATA.find(({ key }) => key === permission)!.label;

/** Why members cannot choose this role themselves, or null if they can. */
export function choosableProblem(role: AccessRole, access: AccessSnapshot): string | null {
  if (isAdminRoleKey(role.key) || isAllUsersRoleKey(role.key)) return `Members cannot choose the role ${role.name} themselves`;
  const granted = [...resolveRolePermissions(role), ...access.overrides
    .filter(({ subject_type, subject_id }) => subject_type === 'role' && subject_id === role.id).flatMap(({ allow }) => allow)];
  const risky = granted.find((permission) => !HARMLESS.has(permission));
  if (risky) return `Members cannot choose the role ${role.name} themselves, because it comes with the permission “${labelOf(risky)}”`;
  const lower = access.roles.find((other) => !isAdminRoleKey(other.key) && !isAllUsersRoleKey(other.key) && other.id !== role.id
    && getRolePosition(other) <= getRolePosition(role) && resolveRolePermissions(other).some((permission) => RANKED.includes(permission)));
  return lower ? `The role ${role.name} has to be below ${lower.name}, or members who choose it are out of reach for ${lower.name}` : null;
}

export const choicesOf = (questions: readonly Question[]): Choice[] => questions.flatMap(({ choices }) => choices);

/** What somebody chose, or what is wrong with it. */
export function readAnswers(questions: readonly Question[], value: unknown): string[] | string {
  if (!Array.isArray(value) || value.length > choicesOf(questions).length) return 'Invalid answers';
  const chosen = new Set<unknown>(value);
  const valid: string[] = [];
  for (const { title, multiple, required, choices } of questions) {
    const ids = choices.filter(({ id }) => chosen.has(id)).map(({ id }) => id);
    if (ids.length > 1 && !multiple) return `“${title}” has only one answer`;
    if (!ids.length && required) return `“${title}” needs an answer`;
    valid.push(...ids);
  }
  return valid.length === chosen.size ? valid : 'The questions have changed. Look at them again';
}
