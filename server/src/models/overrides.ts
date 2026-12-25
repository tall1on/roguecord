import { invalidateAccess, mapOverrideRow } from '../access';
import type { OverrideTarget, PermissionOverride } from '../permissions';
import { dbAll, dbRun } from './store';

export const getPermissionOverrides = async (targetType: OverrideTarget, targetId: string): Promise<PermissionOverride[]> => (
  (await dbAll<Record<string, unknown>>(
    'SELECT * FROM channel_permission_overrides WHERE target_type = ? AND target_id = ? ORDER BY subject_type DESC, subject_id',
    [targetType, targetId]
  )).map(mapOverrideRow)
);

/** Saves an override. One that neither allows nor denies anything is removed. */
export const setPermissionOverride = async (override: PermissionOverride): Promise<void> => {
  const { target_type, target_id, subject_type, subject_id, allow, deny } = override;
  const key = [target_type, target_id, subject_type, subject_id];
  if (allow.length || deny.length) {
    await dbRun(`INSERT INTO channel_permission_overrides (target_type, target_id, subject_type, subject_id, allow, deny) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (target_type, target_id, subject_type, subject_id)
      DO UPDATE SET allow = excluded.allow, deny = excluded.deny, updated_at = CURRENT_TIMESTAMP`, [...key, JSON.stringify(allow), JSON.stringify(deny)]);
  } else {
    await dbRun('DELETE FROM channel_permission_overrides WHERE target_type = ? AND target_id = ? AND subject_type = ? AND subject_id = ?', key);
  }
  invalidateAccess();
};

/** Removes everything a category or channel changes, for all roles and members. */
export const clearPermissionOverrides = async (targetType: OverrideTarget, targetId: string): Promise<void> => {
  await dbRun('DELETE FROM channel_permission_overrides WHERE target_type = ? AND target_id = ?', [targetType, targetId]);
  invalidateAccess();
};
