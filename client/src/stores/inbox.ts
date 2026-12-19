import { reactive, watch, type Ref } from 'vue';
import type { Key } from '../utils/identityVault';
import type { Contact, Letter } from '../workers/inboxWorker';

export function useInbox(identity: Ref<{ fingerprint: string } | null>, getKey: () => Key | undefined, socket: Ref<WebSocket | null>) {
  let worker: Worker | undefined;
  let registering: WebSocket | null = null;
  let subscriptions = new Map<string, 'joined' | 'leaving'>();
  const letters = reactive(new Map<string, Letter>());
  const state = reactive({
    letters, contacts: [] as Contact[], error: '',
    submit(command: object) {
      state.error = '';
      worker?.postMessage(command);
    }
  });
  function remember(url: string, value?: 'joined' | 'leaving') {
    if (value) subscriptions.set(url, value); else subscriptions.delete(url);
    localStorage.setItem(`roguecord.routes.${identity.value?.fingerprint}`, JSON.stringify([...subscriptions]));
  }
  watch(() => identity.value?.fingerprint, fingerprint => {
    worker?.terminate();
    worker = undefined;
    registering = null;
    letters.clear();
    state.contacts = [];
    state.error = '';
    if (!fingerprint) return;
    try {
      subscriptions = new Map(JSON.parse(localStorage.getItem(`roguecord.routes.${fingerprint}`) || '[]'));
      const current = new Worker(new URL('../workers/inboxWorker.ts', import.meta.url), { type: 'module', name: 'inbox' });
      worker = current;
      current.onerror = () => { state.error = 'Could not start the private inbox.'; };
      current.onmessage = ({ data: { type, value } }) => {
        if (worker !== current) return;
        switch (type) {
          case 'register':
            if (registering && registering === socket.value && registering.readyState === WebSocket.OPEN) {
              registering.send(JSON.stringify({ type: 'dm:register', payload: value }));
            }
            break;
          case 'revoked': remember(value); break;
          case 'contacts': state.contacts = value; break;
          case 'error': state.error = value; break;
          case 'history':
          case 'letter':
            for (const item of type === 'history' ? value : [value]) letters.set(`${item.sender}:${item.id}`, item);
            break;
        }
      };
      current.postMessage({ type: 'init', key: getKey(), urls: [...subscriptions.keys()],
        leaving: [...subscriptions].filter(([, state]) => state === 'leaving').map(([url]) => url) });
    } catch { state.error = 'Private inbox unavailable. Check your storage permissions.'; }
  }, { flush: 'sync', immediate: true });

  return {
    state,
    register() {
      registering = socket.value;
      worker?.postMessage({ type: 'register' });
    },
    registered(id: string) {
      if (!registering || registering !== socket.value || id !== identity.value?.fingerprint) return;
      const url = registering.url;
      remember(url, 'joined');
      worker?.postMessage({ type: 'join', url });
    },
    leave(address: string) {
      const url = new URL(address).href;
      if (socket.value?.url === url) {
        registering = null;
        if (socket.value.readyState === WebSocket.OPEN) socket.value.send(JSON.stringify({ type: 'dm:leave' }));
      }
      if (!subscriptions.has(url)) return;
      remember(url, 'leaving');
      worker?.postMessage({ type: 'leave', url });
    }
  };
}
