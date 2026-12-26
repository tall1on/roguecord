export type AuditEntry = {
  /** Who did it. */
  actorId: string;
  /** What was done, such as `channel.update` or `member.ban`. */
  action: string;
  targetType?: 'member' | 'role' | 'channel' | 'category' | 'message' | 'server' | 'invite' | 'key' | 'emoji' | 'sticker' | 'sound' | 'event' | 'thread' | 'webhook';
  targetId?: string | null;
  /** The name at that time, because the target can be gone later. */
  targetName?: string | null;
  reason?: string | null;
  /** What changed. Never passwords, keys or other secrets. */
  details?: Record<string, unknown>;
};

type AuditWriter = (entry: AuditEntry) => Promise<void>;
let writer: AuditWriter | null = null;

/** The audit log registers itself here, so that features do not depend on it. */
export const setAuditWriter = (next: AuditWriter) => { writer = next; };

/** Notes a change made with a right that not every member has. It never fails, because the change already happened. */
export const recordAudit = async (entry: AuditEntry): Promise<void> => {
  try {
    await writer?.(entry);
  } catch (error) {
    console.error('Could not write to the audit log:', error);
  }
};
