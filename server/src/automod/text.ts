/**
 * Brings texts into a form in which simple tricks do not matter. Rules and messages go through the same steps, and
 * every step takes linear time.
 */

// Accents, and marks that decorate letters. Those of scripts that need them for spelling stay.
const MARKS = /[\u0300-\u036f\u0483-\u0489\u0610-\u061a\u064b-\u065f\u0670\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe00-\ufe0f\ufe20-\ufe2f\u{e0100}-\u{e01ef}]/gu;
const INVISIBLE = /[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0]/gu;
// A single one of these stands for up to 18 characters.
const LIGATURES = /[\u3300-\u33ff\ufdf0-\ufdfd\u2800]/g;
const PLAIN = /^[\x20-\x7e]*$/;

const LOOK_ALIKES = new Map<string, string>();
const alike = (letters: string, looksLike: string) => [...letters].forEach((letter, index) => LOOK_ALIKES.set(letter, looksLike[index]!));
// Cyrillic, Greek and Armenian letters whose small and capital forms look like the same Latin letter.
alike('авеѕіјкмнорстухԁԛԝһӏ', 'abesijkmhopctyxdqwhl');
alike('αβεικορτχ', 'abeikoptx');
alike('օս', 'ou');
alike('ıłøđħŧðɑɡɩɪʟɴʀʏʙᴀᴄᴅᴇɢʜᴊᴋᴍᴏᴘᴛᴜᴠᴡᴢꜰꜱƒəɐǝʋ', 'ilodhtdagiilnrybacdeghjkmoptuvwzfsfeaev');
for (const [letter, pair] of [['ß', 'ss'], ['æ', 'ae'], ['œ', 'oe']] as const) LOOK_ALIKES.set(letter, pair);
const letterAt = (index: number) => String.fromCharCode(97 + index);
for (let i = 0; i < 26; i++) {
  LOOK_ALIKES.set(String.fromCodePoint(0x1f150 + i), letterAt(i));
  LOOK_ALIKES.set(String.fromCodePoint(0x1f170 + i), letterAt(i));
}

/** Small letters without accents, in their usual script and without anything invisible. */
export function fold(text: string): string {
  if (PLAIN.test(text)) return text.toLowerCase().replace(/ {2,}/g, ' ');
  // Without the marks first, putting thousands of them in order would take long.
  const letters = text.replace(LIGATURES, ' ').replace(INVISIBLE, '').replace(MARKS, '').normalize('NFKD').replace(MARKS, '').toLowerCase().replace(MARKS, '');
  let result = '';
  for (const letter of letters) result += LOOK_ALIKES.get(letter) ?? letter;
  return result.replace(/\s+/g, ' ');
}

const DIGITS: Record<string, string> = { 0: 'o', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's' };
const TOKEN = /[\p{L}\p{N}@$!|]+/gu;

/** Digits and signs that stand for letters, but only next to letters. A 1 can be two of them. */
const readDigits = (text: string, one: 'i' | 'l') => text.replace(TOKEN, (token) => /\p{L}/u.test(token)
  ? token.replace(/[034578@$]/g, (sign) => DIGITS[sign]!).replace(/1|[!|](?=[\p{L}\p{N}])/gu, (sign) => sign === '!' ? 'i' : sign === '|' ? 'l' : one)
  : token);

/** `f.u-c**k`, also when the signs are formatting that nobody sees. */
const joinParts = (text: string) => text.replace(/(?<=[\p{L}\p{N}])[._\-*~'`|+^\\[]+(?=[\p{L}\p{N}])/gu, '');

/** `fuuuck`. */
const shorten = (text: string, length: 1 | 2) => text.replace(/(\p{L})\1{2,}/gu, length === 1 ? '$1' : '$1$1');

const FLAG_LETTER = /[\u{1f1e6}-\u{1f1ff}]/gu;
const SINGLE_LETTERS = /(?<![\p{L}\p{N}])[\p{L}\p{N}](?:[^\p{L}\p{N}]{1,3}[\p{L}\p{N}](?![\p{L}\p{N}])){2,}/gu;

/** `f u c k`: at least three single letters in a row, without what is between them. */
const readSingleLetters = (text: string): string => {
  const letters = text.replace(FLAG_LETTER, (flag) => ` ${letterAt(flag.codePointAt(0)! - 0x1f1e6)} `);
  return (letters.match(SINGLE_LETTERS) ?? []).map((run) => run.replace(/[^\p{L}\p{N}]+/gu, '')).join('\n');
};

export type Reading = {
  text: string;
  /** Put together from single letters, so nothing is known about where words begin. */
  spelled: boolean;
};

/** Every way in which a text can be meant. Most texts have only one or two. */
export function readingsOf(text: string): Reading[] {
  const base = fold(text);
  const readings = new Set([base]);
  if (/[013-578@$!|]/.test(base)) for (const one of ['i', 'l'] as const) readings.add(readDigits(base, one));
  for (const reading of [...readings]) readings.add(joinParts(reading));
  for (const reading of [...readings]) for (const length of [1, 2] as const) readings.add(shorten(reading, length));
  const spelled = readSingleLetters(readDigits(base, 'i'));
  return [...[...readings].map((entry) => ({ text: entry, spelled: false })), ...(spelled ? [{ text: spelled, spelled: true }] : [])];
}

/** Names have no spaces, but often numbers or CapitalLetters. */
export const splitName = (name: string) => name.slice(0, 256).replace(/(\p{Ll})(?=\p{Lu})|(\p{L})(?=\p{N})|(\p{N})(?=\p{L})/gu, '$& ');
