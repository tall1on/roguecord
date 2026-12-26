import { isPictureAddress, pictureUrl } from '../pictures';

/** A card in a message, checked and in our own form. Pictures are addresses somebody else chose, or `attachment://name`. */
export type RichEmbed = {
  title?: string;
  url?: string;
  description?: string;
  /** 0xRRGGBB */
  color?: number;
  author?: { name: string; url?: string; icon?: string };
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  image?: string;
  thumbnail?: string;
  footer?: { text: string; icon?: string };
  /** ISO 8601 */
  timestamp?: string;
};

export const MAX_EMBEDS = 10;
const MAX_FIELDS = 25;
const MAX_TOTAL = 6000;
const MAX_URL = 2048;

/** Says what is wrong with something a program sent, and where, such as `embeds.0.title`. */
export class FormProblem extends Error {
  constructor(readonly path: string, readonly reason: string) {
    super(`${path}: ${reason}`);
  }
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Text, or undefined if there is none. Numbers and booleans are fine too, because many programs send them. */
export function readText(value: unknown, path: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value !== 'string') throw new FormProblem(path, 'Must be text.');
  const text = value.replaceAll('\0', '').trim();
  if (text.length > max) throw new FormProblem(path, `Must be ${max} or fewer in length.`);
  return text || undefined;
}

export function readWebAddress(value: unknown, path: string): string | undefined {
  const text = readText(value, path, MAX_URL);
  if (!text) return undefined;
  let url: URL | undefined;
  try { url = new URL(text); } catch { /* Not an address. */ }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) throw new FormProblem(path, 'Not a well formed http or https URL.');
  // Escaping can make it longer.
  if (url.href.length > MAX_URL) throw new FormProblem(path, `Must be ${MAX_URL} or fewer in length.`);
  return url.href;
}

function readPicture(value: unknown, path: string): string | undefined {
  // Slack and some programs send the address itself instead of an object.
  const source = isObject(value) ? value.url : value;
  if (typeof source === 'string' && /^attachment:\/\/[^/\\]{1,255}$/.test(source.trim())) return source.trim();
  return readWebAddress(source, isObject(value) ? `${path}.url` : path);
}

function readColor(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const color = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? parseInt(value.slice(1), 16) : Number(value);
  if (!Number.isInteger(color) || color < 0 || color > 0xffffff) throw new FormProblem(path, 'Must be a number from 0 to 16777215.');
  return color;
}

function readTime(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const text = typeof value === 'string' ? value.trim() : '';
  // Without a zone it is UTC, not the time of this computer.
  const time = Date.parse(/^\d{4}-\d\d-\d\d[T ][\d:.]+$/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  if (!Number.isFinite(time) || Math.abs(time) > 8.64e14) throw new FormProblem(path, 'Must be a time in the form of ISO 8601.');
  return new Date(time).toISOString();
}

const readPart = (value: unknown, path: string): Record<string, unknown> => {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) throw new FormProblem(path, 'Must be an object.');
  return value;
};

const readList = (value: unknown, path: string, max: number): unknown[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new FormProblem(path, 'Must be a list.');
  if (value.length > max) throw new FormProblem(path, `Must be ${max} or fewer in length.`);
  return value;
};

function readEmbed(value: unknown, path: string): RichEmbed {
  if (!isObject(value)) throw new FormProblem(path, 'Must be an object.');
  const author = readPart(value.author, `${path}.author`);
  const authorName = readText(author.name, `${path}.author.name`, 256);
  const footer = readPart(value.footer, `${path}.footer`);
  const footerText = readText(footer.text, `${path}.footer.text`, 2048);
  const fields = readList(value.fields, `${path}.fields`, MAX_FIELDS).map((entry, index) => {
    const at = `${path}.fields.${index}`;
    const field = readPart(entry, at);
    const [name, text] = [readText(field.name, `${at}.name`, 256), readText(field.value, `${at}.value`, 1024)];
    if (!name || !text) throw new FormProblem(`${at}.${name ? 'value' : 'name'}`, 'This field is required.');
    return { name, value: text, ...(field.inline === true ? { inline: true } : {}) };
  });
  const embed: RichEmbed = {
    title: readText(value.title, `${path}.title`, 256),
    url: readWebAddress(value.url, `${path}.url`),
    description: readText(value.description, `${path}.description`, 4096),
    color: readColor(value.color, `${path}.color`),
    author: authorName ? { name: authorName, url: readWebAddress(author.url, `${path}.author.url`), icon: readPicture(author.icon_url, `${path}.author.icon_url`) } : undefined,
    fields: fields.length ? fields : undefined,
    image: readPicture(value.image, `${path}.image`),
    thumbnail: readPicture(value.thumbnail, `${path}.thumbnail`),
    footer: footerText ? { text: footerText, icon: readPicture(footer.icon_url, `${path}.footer.icon_url`) } : undefined,
    timestamp: readTime(value.timestamp, `${path}.timestamp`)
  };
  if (!embed.title && !embed.description && !embed.author && !embed.fields && !embed.image && !embed.thumbnail && !embed.footer) {
    throw new FormProblem(path, 'An embed needs some content.');
  }
  return embed;
}

const partsOf = ({ title, description, author, fields, footer }: RichEmbed): string[] =>
  [author?.name, title, description, ...(fields ?? []).flatMap(({ name, value }) => [name, value]), footer?.text].filter((part) => part !== undefined);

/** Checks embeds in the form Discord uses. Throws a `FormProblem`. */
export function readEmbeds(value: unknown, path = 'embeds'): RichEmbed[] {
  const embeds = readList(value, path, MAX_EMBEDS).map((entry, index) => readEmbed(entry, `${path}.${index}`));
  const total = embeds.flatMap(partsOf).reduce((sum, part) => sum + part.length, 0);
  if (total > MAX_TOTAL) throw new FormProblem(path, `The text of all embeds must be ${MAX_TOTAL} or fewer in length, not ${total}.`);
  return embeds;
}

/** All text of the embeds, for the search and for filters. */
export const embedText = (embeds: readonly RichEmbed[]): string => embeds.flatMap(partsOf).join('\n');

const toClientPicture = (address: string | undefined): string | undefined => address && (isPictureAddress(address) ? pictureUrl(address) : address);

/** Embeds the way clients get them: no address of a picture leads anywhere but to this server. */
export const toClientEmbeds = (embeds: readonly RichEmbed[]): RichEmbed[] => embeds.map((embed) => ({
  ...embed,
  image: toClientPicture(embed.image),
  thumbnail: toClientPicture(embed.thumbnail),
  author: embed.author && { ...embed.author, icon: toClientPicture(embed.author.icon) },
  footer: embed.footer && { ...embed.footer, icon: toClientPicture(embed.footer.icon) }
}));
