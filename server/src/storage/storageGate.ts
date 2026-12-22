/**
 * Keeps file writes and storage moves apart. A move works from a list of the files that exist when
 * it starts, so a file saved meanwhile would stay behind in the old storage.
 */
let moving = false;
let writers = 0;
let writersDone: (() => void) | null = null;

export class StorageBusyError extends Error {
  constructor() {
    super('Files are being moved to another storage. Please try again when that has finished.');
  }
}

export const isStorageMoving = () => moving;

/** Runs a file write including its database record, or rejects while storage is being moved. */
export async function withStorageWrite<T>(write: () => Promise<T>): Promise<T> {
  if (moving) throw new StorageBusyError();
  writers += 1;
  try {
    return await write();
  } finally {
    writers -= 1;
    if (writers === 0) writersDone?.();
  }
}

/** Blocks new writes, waits for the running ones to finish, then runs the move. */
export async function withStorageMove<T>(move: () => Promise<T>): Promise<T> {
  if (moving) throw new StorageBusyError();
  moving = true;
  try {
    if (writers > 0) await new Promise<void>((resolve) => { writersDone = resolve; });
    return await move();
  } finally {
    writersDone = null;
    moving = false;
  }
}
