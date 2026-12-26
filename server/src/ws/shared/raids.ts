import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import type { RaidSettings } from '../../community/settings';
import { getOrCreateAutomodUser, raidSettings } from '../../models';
import { rolesIncludeAdmin } from '../../permissions';
import { signal } from '../../signals';
import { formatSeconds, postAlert } from './automod';

/** Joining was paused or allowed again. */
export const joiningPauseChanged = signal<void>();

/** When somebody joined lately. */
let joins: number[] = [];
/** So that there is one alert per wave. */
let alertedAt = 0;

/** After other settings, everything starts from zero. */
export const restartCounting = (): void => { joins = []; alertedAt = 0; };

export const isPaused = ({ paused_until }: RaidSettings, now = Date.now()): boolean => paused_until !== null && paused_until > now;

/** Admins who were removed can always come back. */
const isKnownAdmin = async (userId: string | undefined) => !!userId && rolesIncludeAdmin((await getAccess()).rolesOf(userId));

/** Why nobody new can join now, or null. */
export async function pauseProblem(userId?: string): Promise<string | null> {
  return isPaused(await raidSettings.load()) && !await isKnownAdmin(userId) ? 'This server does not accept new members at the moment. Try again later.' : null;
}

/** Call it after the settings were loaded. It counts at once. */
export async function setPause(until: number | null): Promise<void> {
  const saved = raidSettings.save({ ...raidSettings.current, paused_until: until });
  restartCounting();
  await saved;
  joiningPauseChanged.emit();
}

async function react({ members, seconds, reaction, pause_minutes, alert_channel_id }: RaidSettings): Promise<void> {
  const what = `More than ${members} new member${members === 1 ? '' : 's'} within ${formatSeconds(seconds)}.`;
  const pauses = reaction === 'pause';
  const until = Date.now() + pause_minutes * 60_000;
  if (pauses) await setPause(until);
  await recordAudit({
    actorId: (await getOrCreateAutomodUser()).id, action: pauses ? 'raid.pause' : 'raid.alert', targetType: 'server', reason: what, details: pauses ? { until } : {}
  });
  if (alert_channel_id) await postAlert(alert_channel_id, `**Raid protection:** ${what} ${pauses
    ? `Nobody new can join for ${formatSeconds(pause_minutes * 60)}.` : 'They can still join. You can pause joining in the server settings.'}`);
}

/**
 * Counts somebody who is about to join, or returns null if they are one too many or joining is paused. There is no
 * waiting between counting and deciding, so that many at once cannot slip through. Call the result if they do not join after all.
 */
export async function claimPlace(userId?: string): Promise<(() => void) | null> {
  const exempt = await isKnownAdmin(userId);
  await raidSettings.load();
  const settings = raidSettings.current;
  const now = Date.now();
  if (exempt) return () => {};
  if (isPaused(settings, now)) return null;
  if (!settings.enabled) return () => {};
  joins = joins.filter((at) => at > now - settings.seconds * 1000);
  const tooMany = joins.length >= settings.members;
  if (tooMany && (settings.reaction === 'pause' || alertedAt <= now - settings.seconds * 1000)) {
    alertedAt = now;
    const reacting = react(settings).catch((error) => console.error('Raid protection could not react:', error));
    if (settings.reaction === 'pause') {
      await reacting;
      return null;
    }
  }
  joins.push(now);
  return () => {
    const index = joins.indexOf(now);
    if (index >= 0) joins.splice(index, 1);
  };
}
