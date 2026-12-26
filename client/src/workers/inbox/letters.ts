import { findProblem, type Written } from '../../utils/inboxContent';
import { randomId } from '../../utils/inboxCrypto';
import type { Changes } from '../../utils/inboxRatchet';
import { isId, threadKey, type Letter } from '../../utils/inboxTypes';
import { dispatch, letterParcel, outbox, withdraw } from './delivery';
import { dropFile } from './fileStore';
import { actions, book, history, inbox, isBlocked, post, receipts, routes, save } from './state';

export function makeLetter(sender: string, id: string, members: string[], written: Written, time = Date.now()): Letter {
  const own = sender === inbox.mailbox.id;
  const names: Record<string, string> = {};
  for (const peer of members) {
    const name = book.pins[peer]?.name ?? [...routes.values()].map(route => route.members.get(peer)).find(Boolean);
    if (name) names[peer] = name;
  }
  const { text, image, reply, file, call, edited } = written;
  return {
    sender, id, members: [...members].sort(), names, text, image, reply, file, edited,
    call: call && members.length === 2 ? { ...call, outcome: 'ringing' } : undefined,
    time, read: own, receipt: own ? undefined : randomId(), delivery: {}
  };
}

/** Every device that a message with a file goes to. */
const devicesOf = (members: string[]) => members.flatMap(member => {
  const devices = new Set([...routes.values()].flatMap(route => [...route.devices.get(member) ?? []]));
  if (member === inbox.mailbox.id) devices.delete(inbox.ratchet.device);
  // Whoever has no device yet gets the message later, so the file has to wait.
  else if (!devices.size) devices.add('later');
  return [...devices].map(device => `${member}:${device}`);
});

export async function sendLetter(members: string[], written: Written) {
  const me = inbox.mailbox.id;
  if (members.length > 10 || !members.includes(me) || !members.every(isId) || findProblem(written, members)
    || (members.length === 2 && members.some(isBlocked))) return;
  const letter = makeLetter(me, randomId(), members, written);
  for (const peer of members) if (peer !== me) letter.delivery[peer] = { state: 'Pending' };
  if (letter.file) letter.awaiting = devicesOf(members);
  await save(letter);
  for (const peer of Object.keys(letter.delivery)) await dispatch(letterParcel(letter), peer);
  await dispatch(letterParcel(letter), me);
  return letter;
}

export async function retry(id: string, peer: string) {
  const letter = history.get(`${inbox.mailbox.id}:${id}`);
  const delivery = letter?.delivery[peer];
  if (letter && delivery && !['Delivered', 'Read'].includes(delivery.state)) await dispatch(letterParcel(letter), peer);
}

export async function markRead(key: string) {
  const letter = history.get(key);
  if (!letter || letter.read) return;
  letter.read = true;
  const changes: Changes = new Map();
  if (letter.receipt) {
    withdraw(letter, letter.receipt, changes);
    receipts.delete(letter.receipt);
  }
  letter.receipt = randomId();
  await save(letter, changes);
  await dispatch(letterParcel(letter), letter.sender);
}

/** Only on this device. */
export async function deleteThread(thread: string) {
  const names: string[] = [];
  const files: Promise<void>[] = [];
  const changes: Changes = new Map([[`draft:${thread}`, undefined]]);
  for (const [name, letter] of history) {
    if (threadKey(letter.members) !== thread) continue;
    names.push(name);
    if (letter.file) files.push(dropFile(letter.file));
    const id = letter.sender === inbox.mailbox.id ? letter.id : letter.receipt;
    if (!id) continue;
    for (const peer of letter.sender === inbox.mailbox.id ? letter.members : [letter.sender]) changes.set(outbox(peer, id), undefined);
    withdraw(letter, id, changes);
  }
  // Others still have to hear what was deleted for everybody.
  for (const action of [...actions.values()]) if (action.thread === thread && action.content.kind !== 'delete') {
    withdraw(action, action.id, changes);
    actions.delete(action.id);
    changes.set(`act:${action.id}`, undefined);
  }
  // Keep sessions and seen markers so retries cannot recreate deleted history.
  await inbox.ratchet.commit(changes, undefined, { deleteLetters: names });
  await Promise.all(files);
  for (const name of names) {
    const receipt = history.get(name)?.receipt;
    if (receipt) receipts.delete(receipt);
    history.delete(name);
  }
  post('threadDeleted', thread);
}

