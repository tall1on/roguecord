import { getAccess } from '../../access';
import { claimSlowmodePost, getLastSlowmodePost } from '../../models';
import { connectionManager } from '../connectionManager';

/** The longest slowmode, in seconds: 6 hours. */
export const MAX_SLOWMODE_SECONDS = 6 * 60 * 60;

/** How long this member has to wait between two messages here, in milliseconds. 0 for those it does not apply to. */
async function intervalFor(userId: string, channelId: string): Promise<number> {
  const access = await getAccess();
  const seconds = access.channel(channelId)?.slowmode_seconds ?? 0;
  return seconds > 0 && !access.can(userId, channelId, 'bypass_slowmode') ? seconds * 1000 : 0;
}

/** Milliseconds until this member may post again, or 0 if they may now. */
export async function slowmodeRemaining(userId: string, channelId: string): Promise<number> {
  const interval = await intervalFor(userId, channelId);
  const last = interval ? await getLastSlowmodePost(channelId, userId) : null;
  if (last === null) return 0;
  const remaining = last + interval - Date.now();
  return remaining > 0 && remaining <= 2 * interval ? remaining : 0;
}

export function slowmodeProblem(milliseconds: number): string {
  const seconds = Math.ceil(milliseconds / 1000);
  const [amount, unit] = seconds < 60 ? [seconds, 'second'] : seconds < 3600 ? [Math.ceil(seconds / 60), 'minute'] : [Math.ceil(seconds / 3600), 'hour'];
  return `Slowmode is on. You can write again in ${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

/** Tells all devices of a member how long they have to wait. */
const announce = (userId: string, channel_id: string, remaining_ms: number) =>
  connectionManager.sendToUser(userId, { type: 'slowmode_state', payload: { channel_id, remaining_ms } });

/**
 * Starts the waiting time of a member who posts. Call it last, right before the message is created, and refuse the
 * message if it returns a problem.
 */
export async function claimSlowmode(userId: string, channelId: string): Promise<string | null> {
  const interval = await intervalFor(userId, channelId);
  if (!interval) return null;
  const claimed = await claimSlowmodePost(channelId, userId, interval);
  const remaining = claimed ? interval : Math.max(1, await slowmodeRemaining(userId, channelId));
  announce(userId, channelId, remaining);
  return claimed ? null : slowmodeProblem(remaining);
}
