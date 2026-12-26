import { readTime } from '../../utils/inboxContent';
import type { Changes } from '../../utils/inboxRatchet';
import { isId, letterKey, type CallEntry, type CallInvite, type CallOutcome, type Letter } from '../../utils/inboxTypes';
import { sendAction } from './actions';
import { sendLetter } from './letters';
import { ask, enqueue, history, inbox, post, routes, save } from './state';

// Messages about calls go through the ratchet like all others: the invitation with one half of the secret, and the answer with
// the other. The media and what the server has to know about it belong to the page, see `stores/privateCall.ts`.

const OUTCOMES: CallOutcome[] = ['ringing', 'answered', 'elsewhere', 'declined', 'busy', 'missed', 'cancelled', 'failed', 'ended'];
const isOpen = (outcome: CallOutcome) => outcome === 'ringing' || outcome === 'answered';

const routeTo = (server: string) => [...routes.values()].find(route => route.serverId === server);

function setOutcome(letter: Letter, outcome: CallOutcome, times: Pick<CallEntry, 'started' | 'ended'> = {}) {
  // Without the secret, nobody can listen to a recorded call later, even with this device in their hands.
  letter.call = { ...letter.call!, ...times, outcome, ...(isOpen(outcome) ? {} : { secret: '' }) };
}

/** Calls that were running when the app closed are over. */
export async function closeOldCalls() {
  for (const letter of history.values()) {
    if (!letter.call || !isOpen(letter.call.outcome)) continue;
    const own = letter.sender === inbox.mailbox.id;
    setOutcome(letter, letter.call.outcome === 'answered' ? 'ended' : own ? 'cancelled' : 'missed');
    await inbox.ratchet.commit(new Map(), { name: letterKey(letter), value: letter });
  }
}

export async function startCall(members: string[], call: CallInvite) {
  const letter = await sendLetter(members, { text: '', call });
  if (letter) post('calling', letterKey(letter)); else post('callFailed', call.room);
}

/** A call from somebody arrived, perhaps long after they hung up. */
export function ringing(letter: Letter) {
  const { call } = letter;
  const route = call && routeTo(call.server);
  const isOver = () => enqueue(async () => {
    if (letter.call?.outcome !== 'ringing' || letter.deleted) return;
    setOutcome(letter, 'missed');
    await save(letter);
  });
  if (!call || !route?.features?.calls) return void isOver();
  ask(route, 'call_check', { room: call.room }).then(() => post('ring', letterKey(letter)), isOver);
}

export type CallReport = { key: string; event: 'accept' | 'decline' | 'busy' | 'end'; secret?: string; outcome?: CallOutcome; started?: number; ended?: number };
/** Writes down what happened on this device, and tells who has to know. */
export async function reportCall({ key, event, secret, outcome, started, ended }: CallReport) {
  const letter = history.get(key);
  if (!letter?.call || letter.deleted) return;
  setOutcome(letter, outcome ?? (event === 'accept' ? 'answered' : 'declined'), { started, ended });
  await save(letter);
  const other = letter.members.find(member => member !== inbox.mailbox.id)!;
  await sendAction({ kind: 'call', to: letter.sender, ref: letter.id, event, secret, outcome: letter.call.outcome, started, ended },
    { members: event === 'end' ? [] : [other], subject: `call:${key}:${event}` });
}

export async function receiveCall(sender: string, content: any, changes: Changes) {
  const me = inbox.mailbox.id;
  const letter = isId(content.to) && isId(content.ref) ? history.get(`${content.to}:${content.ref}`) : undefined;
  const { event } = content;
  if (!letter?.call || letter.deleted || !letter.members.includes(sender)) return inbox.ratchet.commit(changes);
  if (sender === me) {
    // Another device of the user took or ended this call.
    if (event === 'end' && OUTCOMES.includes(content.outcome) && !isOpen(content.outcome)) {
      const time = (value: unknown) => value === undefined ? undefined : readTime(value);
      setOutcome(letter, content.outcome, { started: time(content.started), ended: time(content.ended) });
    } else if (letter.call.outcome === 'ringing') setOutcome(letter, event === 'decline' ? 'declined' : event === 'busy' ? 'busy' : 'elsewhere');
    await save(letter, changes);
    return post('callOver', letterKey(letter));
  }
  // The answer to a call from this device. Only the person who was called can give it.
  if (letter.sender !== me || letter.call.outcome !== 'ringing') return inbox.ratchet.commit(changes);
  const secret = typeof content.secret === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(content.secret) ? content.secret : undefined;
  if (event === 'accept' && secret) {
    await inbox.ratchet.commit(changes);
    return post('callAnswer', { key: letterKey(letter), secret });
  }
  if (event !== 'decline' && event !== 'busy') return inbox.ratchet.commit(changes);
  setOutcome(letter, event === 'busy' ? 'busy' : 'declined');
  await save(letter, changes);
  post('callAnswer', { key: letterKey(letter) });
}

/** Something about the media for the server of a call. */
export async function relay({ id, server, request: { type, payload } }: { id: number; server: string; request: { type: string; payload: Record<string, unknown> } }) {
  const route = routeTo(server);
  try {
    if (!route) throw new Error('The connection to the server was lost.');
    post('relayed', { id, payload: await ask(route, type, payload) });
  } catch (error) {
    post('relayed', { id, error: error instanceof Error ? error.message : 'The server refused this.' });
  }
}
