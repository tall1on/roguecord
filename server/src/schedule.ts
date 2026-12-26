/** Long waits are split, because timers are limited and do not notice when the clock of the computer changes. */
const MAX_WAIT_MS = 10 * 60_000;
const AFTER_ERROR_MS = 60_000;

/**
 * Does something at times that are stored in the database. `next` says when it is due again, or null, and `run` does what
 * is due. What was missed while the server did not run is due right away.
 */
export function createSchedule(name: string, { next, run }: { next: () => Promise<number | null>; run: () => Promise<void> }) {
  let timer: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();

  /** One step after the other, so that nothing is done twice. */
  const enqueue = (step: () => Promise<void>): Promise<void> => {
    queue = queue.then(step).catch((error) => {
      console.error(`Could not run the schedule of ${name}:`, error);
      wake(AFTER_ERROR_MS);
    });
    return queue;
  };
  const wake = (delay: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void runNow(), Math.min(delay, MAX_WAIT_MS));
    timer.unref();
  };
  const plan = async (atLeast: number) => {
    const at = await next();
    clearTimeout(timer);
    if (at !== null) wake(Math.max(at - Date.now(), atLeast));
  };
  const runNow = () => enqueue(async () => {
    await run();
    await plan(1000);
  });

  return {
    /** After a time in the database changed. */
    update: () => enqueue(() => plan(1)),
    runNow
  };
}
