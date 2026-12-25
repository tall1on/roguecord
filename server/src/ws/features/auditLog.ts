import type { HandlerMap } from '../registry';
import { type AccessSnapshot, getAccess } from '../../access';
import { setAuditWriter } from '../../audit';
import { type AuditLogEntry, getAuditActions, getAuditEntries, writeAuditEntry } from '../../models';
import { rolesIncludeAdmin } from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import { readCursor, requestIdOf, sendTo } from '../shared/moderation';
import { requireServerPermission } from '../shared/permissionContext';

const PER_PAGE = 50;
/** Entries about hidden channels are left out, so more than one page can be needed to fill one. */
const MAX_READ = 1000;

setAuditWriter(writeAuditEntry);

const strings = (value: unknown): string[] => typeof value === 'string' ? [value]
  : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];

/** Reading the log is no reason to learn of channels that one cannot see. */
function createFilter(access: AccessSnapshot, userId: string) {
  const isAdmin = rolesIncludeAdmin(access.rolesOf(userId));
  const channels = new Set(access.visibleChannels(userId).map(({ id }) => id));
  const categories = new Set(access.visibleCategories(userId).map(({ id }) => id));
  const hidden = isAdmin ? [] : [...access.channels.filter(({ id }) => !channels.has(id)), ...access.categories.filter(({ id }) => !categories.has(id))];
  const names = new Set(hidden.flatMap(({ id, name }) => [id, name, `#${name}`]));

  return (entry: AuditLogEntry): AuditLogEntry | null => {
    // Nobody hears that they were reported, not even admins.
    if (entry.action.startsWith('complaint.') && entry.target_id === userId) return null;
    if (isAdmin) return entry;
    const isPlace = entry.target_type === 'channel' || entry.target_type === 'category';
    if ([entry.target_id, isPlace ? entry.target_name : null, ...strings(entry.details)].some((value) => !!value && names.has(value))) return null;
    const known = !!entry.target_id && (channels.has(entry.target_id) || categories.has(entry.target_id));
    // Nobody can tell any more whether the member could see a channel that is gone.
    return isPlace && !known ? { ...entry, target_name: null, reason: null, details: {} } : entry;
  };
}

const handleGetAuditLog = async (client: ClientConnection, payload: any) => {
  if (!await requireServerPermission(client, 'view_audit_log', 'Insufficient permissions')) return;
  const show = createFilter(await getAccess(), client.userId!);
  const word = (value: unknown) => typeof value === 'string' && value && value.length <= 64 ? value : undefined;
  const filter = { memberId: word(payload?.member_id), action: word(payload?.action) };

  let before = readCursor(payload?.before);
  let hasMore = true;
  const entries: AuditLogEntry[] = [];
  for (let read = 0; hasMore && entries.length < PER_PAGE && read < MAX_READ;) {
    const wanted = PER_PAGE - entries.length;
    const rows = await getAuditEntries({ ...filter, before }, wanted + 1);
    hasMore = rows.length > wanted;
    if (hasMore) rows.pop();
    read += rows.length;
    before = rows.at(-1)?.id ?? before;
    entries.push(...rows.map(show).filter((entry) => entry !== null));
  }
  sendTo(client, 'audit_log', {
    request_id: requestIdOf(payload), entries, next: hasMore ? before ?? null : null, actions: await getAuditActions()
  });
};

/** Message types this module answers. */
export const auditLogHandlers: HandlerMap = { get_audit_log: handleGetAuditLog };
