import { reactive, watch, type Ref } from 'vue';
import type { Key } from '../utils/identityVault';
import { rememberServer, unexpectedAddress } from '../utils/knownServers';
import type { Contact, Letter } from '../workers/inboxWorker';
import type { WatchEvent } from './otherServers';

export function useInbox(identity: Ref<{ fingerprint: string } | null>, getKeys: () => { current: Key; previous: Key[] } | undefined,
  socket: Ref<WebSocket | null>, notify: () => void, onWatch: (event: WatchEvent) => void) {
  let worker: Worker | undefined;
  let registering: WebSocket | null = null;
  let subscriptions = new Map<string, 'joined' | 'leaving'>();
  const letters = reactive(new Map<string, Letter>());
  const threads = reactive(new Map<string, { items: Letter[]; unread: number }>());
  const positions = new Map<string, number>();
  const state = reactive({
    letters, threads, contacts: [] as Contact[], error: '', unread: 0,
    activeThread: '', drafts: new Map<string, string>(),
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
    threads.clear();
    positions.clear();
    state.unread = 0;
    state.activeThread = '';
    state.drafts.clear();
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
          case 'challenge': {
            const { url, serverId } = value;
            const trusted = !serverId || !unexpectedAddress(serverId, url);
            if (serverId && trusted) rememberServer(serverId, url);
            current.postMessage({ type: 'login', url, serverId, trusted });
            break;
          }
          case 'revoked':
            remember(value);
            onWatch({ url: value, type: 'gone', payload: null });
            break;
          case 'watch': onWatch(value); break;
          case 'contacts': state.contacts = value; break;
          case 'error': state.error = value; break;
          case 'threadDeleted': {
            const thread = threads.get(value);
            if (!thread) break;
            for (const item of thread.items) {
              const id = `${item.sender}:${item.id}`;
              positions.delete(id);
              letters.delete(id);
            }
            state.unread -= thread.unread;
            threads.delete(value);
            state.drafts.delete(value);
            if (state.activeThread === value) state.activeThread = '';
            break;
          }
          case 'history':
          case 'letter':
            for (const item of type === 'history' ? value : [value]) {
              const id = `${item.sender}:${item.id}`;
              const key = item.members.join(':');
              const thread = threads.get(key) ?? { items: [], unread: 0 };
              const delta = Number(!item.read) - Number(letters.get(id)?.read === false);
              state.unread += delta;
              thread.unread += delta;
              const index = positions.get(id);
              if (index === undefined) {
                // Messages can arrive long after they were sent.
                let at = thread.items.length;
                while (at > 0 && thread.items[at - 1]!.time > item.time) at--;
                thread.items.splice(at, 0, item);
                for (; at < thread.items.length; at++) positions.set(`${thread.items[at]!.sender}:${thread.items[at]!.id}`, at);
                threads.delete(key);
                threads.set(key, thread);
              } else thread.items[index] = item;
              letters.set(id, item);
              if (type === 'letter' && index === undefined && item.sender !== fingerprint && !item.read) notify();
            }
            break;
        }
      };
      current.postMessage({ type: 'init', key: getKeys()?.current, previous: getKeys()?.previous ?? [], urls: [...subscriptions.keys()],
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
      const active = socket.value?.url === url ? socket.value : null;
      if (active) registering = null;
      if (!subscriptions.has(url)) {
        if (active?.readyState === WebSocket.OPEN) active.send(JSON.stringify({ type: 'dm:leave', payload: { unused: true } }));
        return;
      }
      // Only this device leaves. Messages for the user's other devices stay on the server.
      remember(url, 'leaving');
      onWatch({ url, type: 'gone', payload: null });
      worker?.postMessage({ type: 'leave', url });
    }
  };
}
