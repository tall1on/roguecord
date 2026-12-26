import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import type { getServer, getServerStorageSettings } from '../../models';

type Server = Awaited<ReturnType<typeof getServer>>;
type Storage = Awaited<ReturnType<typeof getServerStorageSettings>>;

/** What is different now, for the details of an entry. */
export const changes = (before: Record<string, unknown>, after: Record<string, unknown>) => Object.fromEntries(Object.keys(after)
  .filter((key) => (before[key] ?? null) !== (after[key] ?? null))
  .map((key) => [key, { from: before[key] ?? null, to: after[key] ?? null }]));

/** The settings window always sends everything, so only what is different now is noted. */
export async function auditServerSettings(actorId: string, server: { before: Server; after: Server }, storage: { before: Storage; after: Storage } | null) {
  const access = await getAccess();
  const target = { actorId, targetType: 'server' as const, targetId: server.after?.id, targetName: server.after?.title };
  const describe = (value: Server) => ({
    title: value?.title,
    rules_channel: value?.rulesChannelId && `#${access.channel(value.rulesChannelId)?.name ?? value.rulesChannelId}`,
    welcome_channel: value?.welcomeChannelId && `#${access.channel(value.welcomeChannelId)?.name ?? value.welcomeChannelId}`
  });
  const details = { ...changes(describe(server.before), describe(server.after)), ...(server.before?.iconPath !== server.after?.iconPath ? { icon: true } : {}) };
  if (Object.keys(details).length) await recordAudit({ ...target, action: 'server.update', details });

  if (!storage) return;
  // Only those who manage the storage may see where it is, and nobody the keys. So the log only says that they changed.
  const configuration = JSON.stringify(storage.before?.s3 ?? null) !== JSON.stringify(storage.after?.s3 ?? null);
  const storageDetails = {
    ...changes({ storage: storage.before?.storageType }, { storage: storage.after?.storageType }), ...(configuration ? { configuration: true } : {})
  };
  if (Object.keys(storageDetails).length) await recordAudit({ ...target, action: 'server.storage', details: storageDetails });
}
