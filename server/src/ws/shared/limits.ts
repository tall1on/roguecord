export const MIN_LIFETIME_S = 30 * 60;
export const MAX_LIFETIME_S = 366 * 24 * 60 * 60;
export const MAX_USES = 10_000;
export const MAX_INVITES_PER_MEMBER = 100;

/** A whole number in this range, null for "no limit", or undefined for anything else. */
const readNumber = (value: unknown, min: number, max: number): number | null | undefined => {
  if (value === null || value === undefined) return null;
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
};

/** How long and how often an invite or key can be used. Null if the client sent nonsense. */
export function readUseLimits(payload: Record<string, unknown> | undefined): { expires_at: number | null; max_uses: number | null } | null {
  const seconds = readNumber(payload?.expires_in, MIN_LIFETIME_S, MAX_LIFETIME_S);
  const max_uses = readNumber(payload?.max_uses, 1, MAX_USES);
  if (seconds === undefined || max_uses === undefined) return null;
  return { expires_at: seconds === null ? null : Date.now() + seconds * 1000, max_uses };
}

/** Why it cannot be used any more, or null if it still can. */
export const useLimitProblem = (entry: { expires_at: number | null; max_uses: number | null; uses: number }): 'expired' | 'used_up' | null =>
  entry.expires_at !== null && entry.expires_at <= Date.now() ? 'expired' : entry.max_uses !== null && entry.uses >= entry.max_uses ? 'used_up' : null;
