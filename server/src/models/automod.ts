import type { AutomodRule } from '../automod/rules';
import { db } from '../db';

type Row = Omit<AutomodRule, 'enabled' | 'block' | 'config' | 'exempt_role_ids' | 'exempt_channel_ids'>
  & Record<'enabled' | 'block', number> & Record<'config' | 'exempt_role_ids' | 'exempt_channel_ids', string>;

/** In the order in which they were created. */
export const getAutomodRules = async (): Promise<AutomodRule[]> =>
  (await db.all<Row>(`SELECT id, name, kind, enabled, config, exempt_role_ids, exempt_channel_ids, block, alert_channel_id, timeout_seconds, message
    FROM automod_rules ORDER BY created_at, rowid`)).map((row) => ({
    ...row,
    enabled: row.enabled === 1,
    block: row.block === 1,
    config: JSON.parse(row.config),
    exempt_role_ids: JSON.parse(row.exempt_role_ids),
    exempt_channel_ids: JSON.parse(row.exempt_channel_ids)
  }) as AutomodRule);

export const saveAutomodRule = async (rule: AutomodRule): Promise<void> => {
  await db.run(`INSERT INTO automod_rules (id, name, kind, enabled, config, exempt_role_ids, exempt_channel_ids, block, alert_channel_id,
      timeout_seconds, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, enabled = excluded.enabled, config = excluded.config, exempt_role_ids = excluded.exempt_role_ids,
      exempt_channel_ids = excluded.exempt_channel_ids, block = excluded.block, alert_channel_id = excluded.alert_channel_id,
      timeout_seconds = excluded.timeout_seconds, message = excluded.message`,
  [rule.id, rule.name, rule.kind, Number(rule.enabled), JSON.stringify(rule.config), JSON.stringify(rule.exempt_role_ids),
    JSON.stringify(rule.exempt_channel_ids), Number(rule.block), rule.alert_channel_id, rule.timeout_seconds, rule.message, Date.now()]);
};

export const deleteAutomodRule = async (id: string): Promise<boolean> => await db.run('DELETE FROM automod_rules WHERE id = ?', [id]) > 0;
