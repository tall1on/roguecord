import { ref, type Ref } from 'vue';
import type { JoinMode } from '../../utils/accessTypes';
import type { MessageHandlers } from './types';

export type JoinCredentials = { code?: string; password?: string };
export type JoinRequest = { address: string; mode: JoinMode; reason: 'missing' | 'invalid' | 'blocked' | 'paused'; message: string };

type JoiningContext = {
  isConnecting: Ref<boolean>;
  isAuthPending: Ref<boolean>;
  getAddress: () => string | null;
  /** Starts the sign-in again on the open connection. Without one, it happens after the reconnect. */
  signIn: () => void;
  disconnect: () => void;
};

/** Getting into servers that want an invite or a password from new members. */
export const useJoining = ({ isConnecting, isAuthPending, getAddress, signIn, disconnect }: JoiningContext) => {
  /** By address, only until the server answered: nothing is tried twice, also not when the connection comes back. */
  const credentials = new Map<string, JoinCredentials>();
  const joinRequest = ref<JoinRequest | null>(null);

  const setJoinCredentials = (address: string, value: JoinCredentials) => { credentials.set(address, value); };
  const getJoinCredentials = (): JoinCredentials => credentials.get(getAddress() ?? '') ?? {};

  const handlers: MessageHandlers = {
    'auth:join_required': (payload) => {
      const address = getAddress();
      if (!address) return;
      isConnecting.value = false;
      isAuthPending.value = false;
      // Nobody looked at them yet when joining is paused, so they can be sent again.
      if (payload.reason !== 'paused') credentials.delete(address);
      const mode: JoinMode = payload.mode === 'password' ? 'password' : 'invite';
      const known = joinRequest.value;
      // After a reconnect the dialog is still open, and says more than that something is missing.
      if (payload.reason === 'missing' && known?.address === address && known.mode === mode) return;
      joinRequest.value = { address, mode, reason: payload.reason, message: String(payload.message ?? '') };
    }
  };

  const joinWith = (value: JoinCredentials) => {
    if (!joinRequest.value) return;
    setJoinCredentials(joinRequest.value.address, value);
    signIn();
  };

  const joinAgain = () => joinWith(getJoinCredentials());

  const finishJoining = () => {
    credentials.delete(getAddress() ?? '');
    joinRequest.value = null;
  };

  return {
    joinRequest,
    setJoinCredentials,
    getJoinCredentials,
    joinWith,
    joinAgain,
    cancelJoining: () => disconnect(),
    finishJoining,
    /** Leaving a server keeps what was entered for the next one. */
    closeJoinRequest: () => { joinRequest.value = null; },
    handlers
  };
};
