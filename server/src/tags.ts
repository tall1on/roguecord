import { isUnicodeEmoji } from './emojiText';

/** What stands next to the name of whoever wears the tag. */
export type TagLook = { text: string; emoji: string | null };
/** The tag of a member, with the server it leads to. */
export type MemberTag = TagLook & { server_id: string; address: string };

const MAX_ADDRESS = 200;
const segmenter = new Intl.Segmenter();

/** Up to four letters, digits and a few signs. Null if it is something else. */
export function readTagText(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 32) return null;
  // One sign can stand for a whole sentence, which this writes out.
  const text = value.normalize('NFKC').trim();
  return /^[\p{L}\p{N}!?&#*+_.-]{1,4}$/u.test(text) ? text : null;
}

export const isTagEmoji = (value: unknown): value is string =>
  typeof value === 'string' && isUnicodeEmoji(value) && [...segmenter.segment(value)].length === 1;

/** An address of a server the way apps save it. It stays as it is, because a URL would leave out some ports. */
export function readTagAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_ADDRESS) return null;
  return /^wss?:\/\/(\[[\da-f:.]+\]|[^\s/?#@\\:[\]]+)(:\d{1,5})?(\/[\w.~/-]*)?$/i.test(value) && URL.parse(value) ? value : null;
}

/** What the app of a member sent as their tag. */
export function readMemberTag(value: unknown): MemberTag | null {
  if (!value || typeof value !== 'object') return null;
  const { server_id, text, emoji = null, address } = value as Record<string, unknown>;
  const tagText = readTagText(text);
  const tagAddress = readTagAddress(address);
  if (!tagText || !tagAddress || typeof server_id !== 'string' || !/^[\w-]{1,64}$/.test(server_id) || (emoji !== null && !isTagEmoji(emoji))) return null;
  return { server_id, text: tagText, emoji, address: tagAddress };
}
