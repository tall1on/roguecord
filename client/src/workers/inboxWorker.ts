import type { Key } from '../utils/identityVault';
import type { Changes } from '../utils/inboxRatchet';
import { createMailbox, identityId } from '../utils/inboxCrypto';
import { openRatchet, readHistory } from '../utils/inboxRatchet';
import { letterKey, type Letter } from '../utils/inboxTypes';
import { edit, loadActions, react, remove, setPerson } from './inbox/actions';
import { closeOldCalls, relay, reportCall, startCall } from './inbox/calls';
import { connect, leave, login } from './inbox/connection';
import { cancelUpload, openFile, upload } from './inbox/files';
import { setLimit, usedSpace } from './inbox/fileStore';
import { deleteThread, markRead, retry, sendLetter } from './inbox/letters';
import { renderTexts } from './inbox/texts';
import { book, enqueue, enrolled, history, inbox, index, leaving, post } from './inbox/state';

/** Brings the conversations along when the user changed their identity key. */
async function importHistory(previous: Key[]) {
  const { mailbox, ratchet } = inbox;
  const done = new Set<string>();
  for (const key of previous) {
    const id = await identityId(key);
    if (done.has(id) || await ratchet.load(`imported:${id}`)) continue;
    let old: Awaited<ReturnType<typeof createMailbox>> | undefined;
    const found = await readHistory(id, async (name, value) => (old ??= await createMailbox(key)).load(name, value));
    for (const included of found.imported) done.add(included);
    const own = (member: string) => member === id ? mailbox.id : member;
    const renamed = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).map(([member, value]) => [own(member), value]));
    const letters = (found.letters as Letter[]).map(({ copies: _copies, receipt: _receipt, unsynced: _unsynced, awaiting: _awaiting, ...letter }): Letter => ({
      ...letter, sender: own(letter.sender), members: letter.members.map(own).sort(), names: renamed(letter.names),
      reactions: letter.reactions && renamed(letter.reactions),
      reply: letter.reply && { ...letter.reply, sender: own(letter.reply.sender) }, imported: true
    })).filter(letter => !history.has(letterKey(letter)));
    book.pins = { ...(found.names as typeof book.pins | undefined), ...book.pins };
    for (let i = 0; i < letters.length; i += 100) {
      await ratchet.commit(new Map(), letters.slice(i, i + 100).map(value => ({ name: letterKey(value), value })));
    }
    for (const letter of letters) index(letter);
    // Kept, so that conversations deleted from now on do not come back.
    await ratchet.commit(new Map<string, unknown>([['names', book.pins], [`imported:${id}`, true],
      ...found.imported.map((included): [string, unknown] => [`imported:${included}`, true])]) as Changes);
  }
}

async function open({ key, previous, urls, leaving: left, fileLimit }: { key: Key; previous?: Key[]; urls: string[]; leaving: string[]; fileLimit: number }) {
  inbox.mailbox = await createMailbox(key);
  await new Promise<void>((resolve, reject) => {
    void navigator.locks.request(`roguecord.inbox.${inbox.mailbox.id}`, { ifAvailable: true }, lock => {
      if (!lock) return reject(new DOMException('Inbox already open', 'InvalidStateError'));
      resolve();
      return new Promise<void>(() => {});
    }).catch(reject);
  });
  inbox.ratchet = await openRatchet(inbox.mailbox.id);
  book.pins = await inbox.ratchet.load('names') ?? {};
  for (const letter of await inbox.ratchet.history(inbox.mailbox.load)) index(letter);
  try { await importHistory(previous ?? []); } catch (error) {
    console.error('Could not import earlier private messages', error);
    post('error', 'Private messages from before your key change could not be loaded. They are still on this device.');
  }
  await loadActions();
  await closeOldCalls();
  post('people', book.people);
  post('drafts', (await inbox.ratchet.list<string>('draft:')).map(([name, text]) => [name.slice('draft:'.length), text]));
  post('history', [...history.values()].sort((a, b) => a.time - b.time));
  for (const url of left) leaving.add(url);
  for (const url of urls) { enrolled.add(url); connect(url); }
  // Files can wait, and messages work without them.
  setLimit(fileLimit).then(usedSpace).then(space => post('space', space), error => console.warn('No storage for files:', error));
}

self.onmessage = ({ data }) => {
  switch (data.type) {
    // These wait for a server or only read, so nothing has to wait for them.
    case 'upload': return void upload(data);
    case 'cancelUpload': return cancelUpload(data.token);
    case 'openFile': return void openFile(data.key);
    case 'relay': return void relay(data);
    case 'texts': return void renderTexts(data.items);
    case 'fileLimit': return void setLimit(data.bytes).then(usedSpace).then(space => post('space', space)).catch(error => console.warn('Could not free storage:', error));
  }
  enqueue(async () => {
    switch (data.type) {
      case 'init': return open(data);
      case 'register': if (inbox.ratchet) post('register', inbox.mailbox.registration); return;
      case 'join': leaving.delete(data.url); enrolled.add(data.url); return connect(data.url);
      case 'login': return login(data);
      case 'leave': return leave(data.url);
      case 'send': return sendLetter(data.members, { text: data.text, image: data.image, reply: data.reply });
      case 'retry': return retry(data.id, data.peer);
      case 'edit': return edit(data.key, data.text);
      case 'remove': return remove(data.key);
      case 'react': return react(data.key, data.emoji);
      case 'person': return setPerson(data.person, data.value);
      case 'draft': return inbox.ratchet.commit(new Map([[`draft:${data.thread}`, data.text || undefined]]));
      case 'deleteThread': return deleteThread(data.key);
      case 'read': return markRead(data.key);
      case 'call': return startCall(data.members, data.call);
      case 'reportCall': return reportCall(data);
    }
  });
};
