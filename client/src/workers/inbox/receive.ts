import { applyMark, readChange } from '../../utils/inboxChanges';
import { readTime, unpackText } from '../../utils/inboxContent';
import { randomId } from '../../utils/inboxCrypto';
import { isId, letterKey } from '../../utils/inboxTypes';
import { change, receivePeople } from './actions';
import { receiveCall, ringing } from './calls';
import { dispatch, getKey, letterParcel, outbox } from './delivery';
import { confirmKept } from './files';
import { makeLetter } from './letters';
import { history, inbox, isBlocked, marks, post, save, send, type Route } from './state';

export async function receive(route: Route, sender: string, id: string, body: string) {
  const { mailbox, ratchet } = inbox;
  if (!isId(sender) || !isId(id) || typeof body !== 'string' || body.length > 49152) return;
  const key = await getKey(route, sender);
  const ack = () => {
    if (route.socket.readyState === WebSocket.OPEN) send(route, 'ack', { peer: sender, id });
  };
  const seen = `seen:${sender}:${id}`;
  if (await ratchet.load(seen)) return ack();
  let frame;
  // Not signed by its sender, so no device can ever read it. Drop it instead of keeping it queued.
  try { frame = await mailbox.open(key, id, body); } catch { return ack(); }
  let result;
  try {
    result = await ratchet.incoming(sender, id, frame);
  } catch {
    post('error', 'A private message could not be verified on this device. No delivery receipt was sent.');
    return;
  }
  const { content: data, changes } = result;
  changes.set(seen, true);
  const own = sender === mailbox.id;
  // Nothing of somebody who is blocked gets here. They are not told.
  const blocked = !own && isBlocked(sender);
  if (data?.kind === 'text') {
    const { members } = data;
    const written = unpackText(data);
    if (!Array.isArray(members) || members.length > 10 || !members.every(isId) || !members.includes(sender)
      || !members.includes(mailbox.id) || new Set(members).size !== members.length || !written || blocked) {
      await ratchet.commit(changes);
      return ack();
    }
    const existing = history.get(`${sender}:${id}`);
    const letter = existing ?? makeLetter(sender, id, members, written, readTime(data.time));
    const mark = marks.get(letterKey(letter));
    if (mark) {
      applyMark(letter, mark);
      if (letter.deleted) letter.read = true;
      marks.delete(letterKey(letter));
      changes.set(`mark:${letterKey(letter)}`, undefined);
    }
    // A sent copy from another local device is already read and needs no receipt.
    if (own) {
      if (letter.call) letter.call = { ...letter.call, outcome: 'elsewhere', secret: '' };
      await save(letter, changes);
      return ack();
    }
    // ACK only after commit. A retry of a saved letter can replace a lost receipt.
    if (!letter.receipt) letter.receipt = randomId();
    await save(letter, changes);
    ack();
    if (letter.call && !existing) ringing(letter);
    if (letter.receipt) await dispatch(letterParcel(letter), sender);
    return;
  }
  if (isId(data?.ref) && (data.kind === 'Read' || data.kind === 'Delivered')) {
    const letter = history.get(`${mailbox.id}:${data.ref}`);
    if (letter && !own && letter.members.includes(sender) && letter.delivery[sender]?.state !== 'Read') {
      if (!letter.deleted) letter.delivery[sender] = { state: data.kind };
      changes.set(outbox(sender, data.ref), undefined);
      const copies = letter.copies?.[sender];
      for (const copy of copies ?? []) {
        if (copy.state === 'Accepted') changes.set(`${outbox(sender, data.ref)}:${copy.device}`, undefined);
      }
      if (copies?.every(c => c.state === 'Accepted')) delete letter.copies![sender];
      await save(letter, changes);
      return ack();
    }
  }
  const content = blocked ? null : readChange(data, id);
  if (content) await change(sender, content, changes);
  else if (own && data?.kind === 'people') await receivePeople(data, changes);
  else if (!blocked && data?.kind === 'got') await confirmKept(sender, frame.sender, data, changes);
  else if (!blocked && data?.kind === 'call') await receiveCall(sender, data, changes);
  // Something that this version does not know.
  else await ratchet.commit(changes);
  ack();
}
