import type { ParkedCall } from './callLink';

/**
 * Between the chat store and the call, which needs that store. When another server is opened during a call, the chat
 * store offers the connection it is about to give up.
 */
export const callPark: {
  /** Whether a call continues on the server that is left now. */
  wants: () => boolean;
  keep: (call: ParkedCall) => void;
  /** Whether the current call uses a connection of its own, so that messages of the open server are not for it. */
  isParked: () => boolean;
} = { wants: () => false, keep: () => {}, isParked: () => false };
