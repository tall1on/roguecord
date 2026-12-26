/** Allows `max` uses per key within `windowMs`. */
export function createRateLimit({ max, windowMs, now = Date.now }: { max: number; windowMs: number; now?: () => number }) {
  const uses = new Map<string, number[]>();
  return {
    /** How many milliseconds are left until the next use is allowed. 0 counts one now. */
    claim(key: string): number {
      const time = now();
      if (uses.size > 5000) for (const [old, times] of uses) if (times.at(-1)! <= time - windowMs) uses.delete(old);
      const recent = (uses.get(key) ?? []).filter((at) => at > time - windowMs);
      if (recent.length >= max) return recent[0]! + windowMs - time;
      recent.push(time);
      uses.set(key, recent);
      return 0;
    }
  };
}
