import { isIPv6 } from 'node:net';

type AttemptLimitOptions = { max: number; windowMs: number; now?: () => number };

/** Whoever has one IPv6 address usually has all that share its first half. */
export function network(address = '') {
  if (!isIPv6(address)) return address;
  const [head = '', tail] = address.toLowerCase().split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':');
}

/** Slows down guessing: only so many wrong attempts per address and time. */
export function createAttemptLimit({ max, windowMs, now = Date.now }: AttemptLimitOptions) {
  const failures = new Map<string, { count: number; until: number }>();

  return {
    /** Counts an attempt before it is checked, so that many at once cannot slip through. False means: do not even look. */
    start(address: string | undefined): boolean {
      const time = now();
      if (failures.size > 5000) for (const [key, entry] of failures) if (entry.until <= time) failures.delete(key);
      const key = network(address);
      const entry = failures.get(key);
      if (!entry || entry.until <= time) failures.set(key, { count: 1, until: time + windowMs });
      else if (entry.count >= max) return false;
      else entry.count++;
      return true;
    },
    /** The attempt was right, so it does not count. */
    succeed(address: string | undefined) {
      const entry = failures.get(network(address));
      if (entry && entry.count > 0) entry.count--;
    }
  };
}

/** Shared by invites, the server password and privilege keys. */
export const secretAttempts = createAttemptLimit({ max: 10, windowMs: 10 * 60_000 });
