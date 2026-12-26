import { computed, reactive, watch, type Ref } from 'vue';
import type { Key } from '../utils/identityVault';
import { letterKey, threadKey, type Contact, type Letter, type MessageRef, type Person, type RelayFeatures } from '../utils/inboxTypes';
import { rememberServer, unexpectedAddress } from '../utils/knownServers';
import { keptFilesLimit, useInboxFiles } from './inboxFiles';
import type { WatchEvent } from './otherServers';

export type RenderedText = { text: string; html: string; plain: string };
/** Something about a call from the worker, for `stores/privateCall.ts`. */
export type CallMessage = { type: string; value: any };
const CALL_MESSAGES = ['ring', 'calling', 'callFailed', 'callAnswer', 'callOver', 'callEvent', 'relayed'];
const DRAFT_DELAY_MS = 800;

export function useInbox(identity: Ref<{ fingerprint: string } | null>, getKeys: () => { current: Key; previous: Key[] } | undefined,
  socket: Ref<WebSocket | null>, notify: (letter: Letter) => void, onWatch: (event: WatchEvent) => void) {
  let worker: Worker | undefined;
  let registering: WebSocket | null = null;
  let subscriptions = new Map<string, 'joined' | 'leaving'>();
  const letters = reactive(new Map<string, Letter>());
  const threads = reactive(new Map<string, { items: Letter[]; unread: number }>());
  const positions = new Map<string, number>();
  const tell = (command: object) => worker?.postMessage(command);
  const files = useInboxFiles(tell);
  const callListeners = new Set<(message: CallMessage) => void>();
  const state = reactive({
    letters, threads, contacts: [] as Contact[], error: '', unread: 0,
    /** The conversation in view, if one is. */
    readThread: '',
    activeThread: '', drafts: new Map<string, string>(),
    /** Blocked and verified people, by fingerprint. */
    people: {} as Record<string, Person>,
    /** What the connected servers offer for private messages. */
    relays: [] as RelayFeatures[],
    /** Messages as HTML and as one line, by their key. */
    texts: new Map<string, RenderedText>(),
    files: files.state,
    submit(command: object) {
      state.error = '';
      tell(command);
    },
    /** Asks for the markup of messages that are about to be shown. */
    prepareTexts(shown: Letter[]) {
      const items = shown.filter(letter => letter.text && state.texts.get(letterKey(letter))?.text !== letter.text)
        .map(letter => ({ key: letterKey(letter), text: letter.text }));
      if (items.length) tell({ type: 'texts', items });
    },
    find: (ref: MessageRef | undefined) => ref && letters.get(letterKey(ref)),
    isBlocked: (person: string) => state.people[person]?.blocked === true,
    isVerified: (person: string) => state.people[person]?.verified === true,
    onCall(listener: (message: CallMessage) => void) {
      callListeners.add(listener);
      return () => callListeners.delete(listener);
    }
  });
  function remember(url: string, value?: 'joined' | 'leaving') {
    if (value) subscriptions.set(url, value); else subscriptions.delete(url);
    localStorage.setItem(`roguecord.routes.${identity.value?.fingerprint}`, JSON.stringify([...subscriptions]));
  }

  // Drafts are as private as messages, so they are only kept encrypted.
  let saved = new Map<string, string>();
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  const saveDrafts = () => {
    clearTimeout(draftTimer);
    for (const thread of new Set([...saved.keys(), ...state.drafts.keys()])) {
      const text = state.drafts.get(thread) ?? '';
      if ((saved.get(thread) ?? '') !== text) tell({ type: 'draft', thread, text });
    }
    saved = new Map(state.drafts);
  };
  const draftList = computed(() => JSON.stringify([...state.drafts]));
  watch(draftList, () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDrafts, DRAFT_DELAY_MS);
  });
  if (typeof window !== 'undefined') window.addEventListener('pagehide', saveDrafts);

  function addLetters(items: Letter[], isNew: boolean) {
    for (const item of items) {
      const id = letterKey(item);
      const key = threadKey(item.members);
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
        for (; at < thread.items.length; at++) positions.set(letterKey(thread.items[at]!), at);
        threads.delete(key);
        threads.set(key, thread);
      } else thread.items[index] = item;
      letters.set(id, item);
      if (item.deleted) {
        files.state.release(id);
        state.texts.delete(id);
      }
      if (isNew && index === undefined && item.sender !== identity.value?.fingerprint && !item.read) notify(item);
    }
  }
  function removeThread(key: string) {
    const thread = threads.get(key);
    if (!thread) return;
    for (const item of thread.items) {
      const id = letterKey(item);
      positions.delete(id);
      letters.delete(id);
      state.texts.delete(id);
      files.state.release(id);
    }
    state.unread -= thread.unread;
    threads.delete(key);
    state.drafts.delete(key);
    if (state.activeThread === key) state.activeThread = '';
  }

  watch(() => identity.value?.fingerprint, fingerprint => {
    worker?.terminate();
    worker = undefined;
    registering = null;
    letters.clear();
    threads.clear();
    positions.clear();
    files.reset();
    clearTimeout(draftTimer);
    saved = new Map();
    state.drafts.clear();
    Object.assign(state, { unread: 0, activeThread: '', contacts: [], people: {}, relays: [], error: '' });
    state.texts.clear();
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
          case 'people': state.people = value; break;
          case 'relays': state.relays = value; break;
          case 'drafts':
            // What was typed meanwhile is newer.
            for (const [thread, text] of value) if (!state.drafts.has(thread)) state.drafts.set(thread, text);
            saved = new Map(value);
            break;
          case 'texts': for (const { key, ...rendered } of value) if (letters.has(key)) state.texts.set(key, rendered); break;
          case 'error': state.error = value; break;
          case 'threadDeleted': removeThread(value); break;
          case 'history': addLetters(value, false); break;
          case 'letter': addLetters([value], true); break;
          default:
            if (CALL_MESSAGES.includes(type)) for (const listener of callListeners) listener({ type, value });
            else files.receive(type, value);
        }
      };
      current.postMessage({ type: 'init', key: getKeys()?.current, previous: getKeys()?.previous ?? [], urls: [...subscriptions.keys()],
        leaving: [...subscriptions].filter(([, state]) => state === 'leaving').map(([url]) => url), fileLimit: keptFilesLimit.value * 1024 * 1024 });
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
