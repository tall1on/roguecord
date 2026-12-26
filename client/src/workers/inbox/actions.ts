import { applyChange, applyPerson, changeTarget, nextRevision, packPeople, readChange, readPeople, type Change, type Mark } from '../../utils/inboxChanges';
import { findProblem } from '../../utils/inboxContent';
import { randomId } from '../../utils/inboxCrypto';
import type { Changes } from '../../utils/inboxRatchet';
import { letterKey, threadKey, type Letter, type Person } from '../../utils/inboxTypes';
import { actionParcel, dispatch, withdraw } from './delivery';
import { dropFile } from './fileStore';
import { deleteStored } from './files';
import { actions, book, history, inbox, marks, post, routes, save, type Action } from './state';

/** Changes that nobody could be told for this long are given up, and so are those whose message never came. */
const LIFETIME = 60 * 24 * 60 * 60 * 1000;
const MAX_MARKS_PER_PERSON = 500;

type ActionOptions = {
  id?: string; members: string[]; subject: string;
  /** Whether the user's other devices get it, on by default. */
  synced?: boolean;
};
/** Tells people about something that is not a message. */
export async function sendAction(content: Action['content'], { id = randomId(), members, subject, synced = true }: ActionOptions) {
  const me = inbox.mailbox.id;
  const changes: Changes = new Map();
  for (const old of [...actions.values()]) if (old.subject === subject) {
    withdraw(old, old.id, changes);
    actions.delete(old.id);
    changes.set(`act:${old.id}`, undefined);
  }
  const action: Action = {
    id, content, subject, synced, thread: threadKey(members), created: Date.now(),
    delivery: Object.fromEntries(members.filter(peer => peer !== me).map(peer => [peer, { state: 'Pending' }])),
    ...(synced ? { unsynced: true } : {})
  };
  const parcel = actionParcel(action);
  await parcel.save(changes);
  for (const peer of Object.keys(action.delivery)) await dispatch(parcel, peer);
  if (synced) await dispatch(parcel, me);
}

export async function loadActions() {
  const expired = Date.now() - LIFETIME;
  const changes: Changes = new Map();
  for (const [name, action] of await inbox.ratchet.list<Action>('act:')) {
    if (action.created > expired) { actions.set(action.id, action); continue; }
    withdraw(action, action.id, changes);
    changes.set(name, undefined);
  }
  for (const [name, mark] of await inbox.ratchet.list<Mark>('mark:')) {
    if (mark.at > expired) marks.set(letterKey(mark), mark); else changes.set(name, undefined);
  }
  book.people = await inbox.ratchet.load('people') ?? {};
  if (changes.size) await inbox.ratchet.commit(changes);
}

/** Applies a change to the message on this device, or keeps it until the message is here. */
export async function change(sender: string, content: Change, changes: Changes = new Map()) {
  const target = changeTarget(content, sender);
  const key = letterKey(target);
  const letter = history.get(key);
  if (letter) {
    const { file } = letter;
    if (!applyChange(letter, content, sender)) return inbox.ratchet.commit(changes);
    if (letter.deleted) {
      withdrawLetter(letter, changes);
      if (file) await dropFile(file);
    }
    return save(letter, changes);
  }
  const mark: Mark = marks.get(key) ?? { ...target, text: '', at: Date.now(), by: sender };
  if (applyChange(mark, content, sender)) {
    marks.delete(key);
    // One person cannot fill the storage with changes of messages that do not exist.
    const own = [...marks].filter(([, entry]) => entry.by === sender);
    for (const [name] of own.slice(0, Math.max(0, own.length - MAX_MARKS_PER_PERSON + 1))) {
      marks.delete(name);
      changes.set(`mark:${name}`, undefined);
    }
    marks.set(key, mark);
    changes.set(`mark:${key}`, mark);
  }
  await inbox.ratchet.commit(changes);
}

/** A deleted message does not go to anybody anymore, and nobody has to read it. */
function withdrawLetter(letter: Letter, changes: Changes) {
  letter.read = true;
  if (letter.sender !== inbox.mailbox.id) return;
  withdraw(letter, letter.id, changes);
  letter.delivery = {};
}

/** Messages that the user can change something about. */
function changeable(key: string, own: boolean): Letter | undefined {
  const letter = history.get(key);
  return letter && !letter.deleted && !letter.imported && (!own || letter.sender === inbox.mailbox.id) ? letter : undefined;
}

export async function edit(key: string, text: string) {
  const letter = changeable(key, true);
  if (!letter || letter.call || text === letter.text || findProblem({ ...letter, text }, letter.members)) return;
  const id = randomId();
  const edited = { rev: nextRevision(letter.edited), id, time: Date.now() };
  await change(letter.sender, { kind: 'edit', ref: letter.id, text, edited });
  await sendAction({ kind: 'edit', ref: letter.id, text, rev: edited.rev, time: edited.time },
    { id, members: letter.members, subject: `edit:${letter.id}` });
}

export async function remove(key: string) {
  const letter = changeable(key, true);
  if (!letter) return;
  // The file only waits on servers where this user put it.
  if (letter.file) deleteStored(letter.file);
  await change(letter.sender, { kind: 'delete', ref: letter.id });
  await sendAction({ kind: 'delete', ref: letter.id }, { members: letter.members, subject: `edit:${letter.id}` });
}

export async function react(key: string, emoji: string) {
  const letter = changeable(key, false);
  if (!letter) return;
  const me = inbox.mailbox.id;
  const last = letter.reactions?.[me];
  const emojis = last?.emojis.includes(emoji) ? last.emojis.filter(entry => entry !== emoji) : [...last?.emojis ?? [], emoji];
  const id = randomId();
  const content = readChange({ kind: 'react', to: letter.sender, ref: letter.id, emojis, rev: nextRevision(last) }, id);
  if (content?.kind !== 'react') return;
  await change(me, content);
  await sendAction({ kind: 'react', to: letter.sender, ref: letter.id, emojis: content.reaction.emojis, rev: content.reaction.rev },
    { id, members: letter.members, subject: `react:${key}` });
}

// --- Decisions about people ---

const savePeople = async (changes: Changes = new Map()) => {
  await inbox.ratchet.commit(changes.set('people', book.people));
  post('people', book.people);
};

export async function setPerson(person: string, value: Partial<Pick<Person, 'blocked' | 'verified'>>) {
  if (person === inbox.mailbox.id) return;
  const last = book.people[person];
  const { blocked = false, verified = false } = last ?? {};
  book.people[person] = { blocked, verified, ...value, rev: nextRevision(last), id: randomId() };
  await savePeople();
  await sendAction({ kind: 'people', people: [{ person, ...book.people[person] }] }, { members: [], subject: `person:${person}` });
}

export async function receivePeople(content: any, changes: Changes) {
  const changed = readPeople(content).filter(entry => applyPerson(book.people, entry));
  if (changed.length) await savePeople(changes); else await inbox.ratchet.commit(changes);
}

/** Tells devices of this user that are new here who is blocked or verified. */
export async function introduceDevices() {
  const { mailbox, ratchet } = inbox;
  const told = await ratchet.load<string[]>('peopleDevices') ?? [];
  const devices = new Set([...routes.values()].flatMap(route => [...route.devices.get(mailbox.id) ?? []]));
  devices.delete(ratchet.device);
  if ([...devices].every(device => told.includes(device))) return;
  await ratchet.commit(new Map([['peopleDevices', [...new Set([...told, ...devices])].slice(-50)]]));
  for (const [index, content] of packPeople(book.people).entries()) await sendAction(content, { members: [], subject: `people:${index}` });
}
