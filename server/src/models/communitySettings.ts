import { DEFAULT_QUESTIONS, DEFAULT_RAID, DEFAULT_RULES, DEFAULT_WELCOME } from '../community/settings';
import { db } from '../db';

/** A setting that is read once and then kept, because every join needs it. */
function createSetting<T extends object>(name: string, initial: T) {
  let loading: Promise<void> | null = null;
  const read = async () => {
    const row = await db.get<{ value: string }>('SELECT value FROM community_settings WHERE name = ?', [name]);
    if (row) setting.current = { ...initial, ...JSON.parse(row.value) as Partial<T> };
  };
  const setting = {
    /** Only right after `load`. For code that must not wait between reading and deciding. */
    current: initial,
    async load(): Promise<T> {
      loading ??= read().catch((error) => { loading = null; throw error; });
      await loading;
      return setting.current;
    },
    /** Call it after `load`. The new value counts at once, also while it is still being stored. */
    async save(value: T): Promise<void> {
      setting.current = value;
      await db.run('INSERT INTO community_settings (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value',
        [name, JSON.stringify(value)]);
    }
  };
  return setting;
}

export const raidSettings = createSetting('raid', DEFAULT_RAID);
export const rulesSettings = createSetting('rules', DEFAULT_RULES);
export const questionsSettings = createSetting('questions', DEFAULT_QUESTIONS);
export const welcomeSettings = createSetting('welcome', DEFAULT_WELCOME);
