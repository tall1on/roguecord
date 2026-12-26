/**
 * Runs something at most once per `intervalMs` for each key: right away, and once more at the end if it was asked for
 * again. So that many changes in a short time become one update.
 */
export function createCombiner(name: string, intervalMs: number, run: (key: string) => Promise<void>) {
  /** Keys that ran not long ago, and whether they have to run again. */
  const waiting = new Map<string, boolean>();
  const start = (key: string) => {
    waiting.set(key, false);
    run(key).catch((error) => console.error(`Could not send an update of ${name}:`, error));
    setTimeout(() => {
      if (waiting.get(key)) start(key);
      else waiting.delete(key);
    }, intervalMs).unref();
  };
  return (key: string) => {
    if (waiting.has(key)) waiting.set(key, true);
    else start(key);
  };
}
