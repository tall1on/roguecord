/**
 * Custom emoji, stickers and sounds of a server. This file has no imports on purpose: the client uses it too, so that it
 * prepares files the way the server wants them.
 */
export type ExpressionKind = 'emoji' | 'sticker' | 'sound';

type Rule = {
  /** How many a server can have. */
  count: number;
  /** Of one file. */
  bytes: number;
  /** Longest side of a picture. Animated ones cannot be scaled down, so they may be larger. */
  side: number;
  maxSide: number;
};

export const EXPRESSION_RULES: Record<ExpressionKind, Rule> = {
  emoji: { count: 200, bytes: 256 * 1024, side: 128, maxSide: 512 },
  sticker: { count: 100, bytes: 512 * 1024, side: 320, maxSide: 640 },
  sound: { count: 100, bytes: 512 * 1024, side: 0, maxSide: 0 }
};
export const EXPRESSION_KINDS = Object.keys(EXPRESSION_RULES) as ExpressionKind[];

export const MAX_SOUND_SECONDS = 5;
export const MAX_EXPRESSION_NAME = 32;

/** Names of emoji are written into texts between colons. */
const EMOJI_NAME = /^\w{2,32}$/;
/** Nothing that would be formatting, because the name of a sticker becomes the text of its message. */
const TITLE = /^[\p{L}\p{M}\p{N} '’!?.,&()-]{2,32}$/u;

/** The name as it is stored, or null if it cannot be one. */
export const readExpressionName = (kind: ExpressionKind, value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/ +/g, ' ');
  return (kind === 'emoji' ? EMOJI_NAME.test(name) : TITLE.test(name) && /[\p{L}\p{N}]/u.test(name)) ? name : null;
};

export const nameRule = (kind: ExpressionKind): string => kind === 'emoji'
  ? 'Names of emoji have 2 to 32 letters, digits or underscores'
  : 'Names have 2 to 32 letters, digits, spaces or simple punctuation';

/** A free name made from a file name. */
export const suggestExpressionName = (kind: ExpressionKind, fileName: string, taken: ReadonlySet<string>): string => {
  const base = fileName.replace(/\.[^.]*$/, '');
  const cleaned = kind === 'emoji'
    ? base.normalize('NFKD').replace(/\p{M}/gu, '').replace(/\W+/g, '_').replace(/^_+|_+$/g, '')
    : base.replace(/[^\p{L}\p{M}\p{N}'’!?.,&()-]+/gu, ' ').trim();
  const start = [...cleaned].slice(0, MAX_EXPRESSION_NAME).join('').trim();
  const name = readExpressionName(kind, start) ?? kind;
  const separator = kind === 'emoji' ? '_' : ' ';
  let result = name;
  for (let number = 2; taken.has(result.toLowerCase()); number++) {
    const suffix = `${separator}${number}`;
    result = [...name].slice(0, MAX_EXPRESSION_NAME - suffix.length).join('') + suffix;
  }
  return result;
};

/** The text of a message that is a sticker. */
export const stickerText = (name: string): string => `Sticker: ${name}`;

/** How a custom emoji is stored in texts and reactions. The name only helps when the emoji is gone. */
export const customEmojiText = ({ id, name, animated }: { id: string; name: string; animated: boolean }): string =>
  `<${animated ? 'a' : ''}:${name}:${id}>`;
const CUSTOM_EMOJI = /^<(a?):(\w{2,32}):([\w-]{1,64})>$/;
export const readCustomEmoji = (text: string): { id: string; name: string; animated: boolean } | null => {
  const match = CUSTOM_EMOJI.exec(text);
  return match && { id: match[3]!, name: match[2]!, animated: match[1] === 'a' };
};
