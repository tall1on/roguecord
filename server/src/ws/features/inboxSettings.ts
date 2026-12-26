import { recordAudit } from '../../audit';
import { getInboxSettings, getServer, INBOX_LIMITS, setInboxSettings, type InboxSettings } from '../../models';
import { inboxSettingsChanged } from '../../signals';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { requireServerPermission } from '../shared/permissionContext';
import { reply, replyError } from '../shared/reply';

const PROBLEM = 'You cannot change the settings for private messages';

const handleGetInboxSettings = async (client: ClientConnection) => {
  if (!await requireServerPermission(client, 'manage_server_settings', PROBLEM)) return;
  reply(client, 'inbox_settings', { ...await getInboxSettings(), limits: INBOX_LIMITS });
};

const handleUpdateInboxSettings = async (client: ClientConnection, payload: Partial<InboxSettings> | undefined) => {
  const context = await requireServerPermission(client, 'manage_server_settings', PROBLEM);
  if (!context) return;
  const { files, calls, file_size, file_quota, file_days } = payload ?? {};
  const fits = (value: unknown, { min, max }: { min: number; max: number }): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
  if (typeof files !== 'boolean' || typeof calls !== 'boolean' || !fits(file_size, INBOX_LIMITS.file_size)
    || !fits(file_quota, INBOX_LIMITS.file_quota) || !fits(file_days, INBOX_LIMITS.file_days)) return replyError(client, 'Invalid settings');
  if (file_quota < file_size) return replyError(client, 'The space for each member has to fit at least one file');

  const before = await getInboxSettings();
  const next: InboxSettings = { files, calls, file_size, file_quota, file_days };
  const changed = (Object.keys(next) as (keyof InboxSettings)[]).filter((key) => next[key] !== before[key]);
  if (changed.length) {
    await setInboxSettings(next);
    await recordAudit({
      actorId: context.user.id, action: 'server.inbox_settings', targetType: 'server', targetId: context.serverId, targetName: (await getServer())?.title,
      details: Object.fromEntries(changed.map((key) => [key, { from: before[key], to: next[key] }]))
    });
    inboxSettingsChanged.emit();
  }
  reply(client, 'inbox_settings', { ...next, limits: INBOX_LIMITS });
};

/** Message types this module answers. */
export const inboxSettingsHandlers: HandlerMap = {
  get_inbox_settings: handleGetInboxSettings,
  update_inbox_settings: handleUpdateInboxSettings
};
