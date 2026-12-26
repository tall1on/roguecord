import { readAllowedHost } from './links';
import { AUTOMOD_LIMITS as LIMITS, type AutomodKind, type LinksConfig, type Rate, type SpamConfig, type WordsConfig } from './rules';
import { readPattern } from './words';

type Payload = Record<string, unknown>;
export const isRecord = (value: unknown): value is Payload => !!value && typeof value === 'object' && !Array.isArray(value);

/** A text without spaces around it, or undefined if it is none or too long. */
export const readText = (value: unknown, max: number): string | undefined => {
  const text = typeof value === 'string' && value.length <= max * 4 ? value.trim() : undefined;
  return text !== undefined && text.length <= max ? text : undefined;
};
export const readInteger = (value: unknown, min: number, max: number): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
export const readIds = (value: unknown, max: number): string[] | undefined =>
  Array.isArray(value) && value.length <= max && value.every((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128) ? [...new Set(value)] : undefined;

/** The words of a list without doubles, or what is wrong with it. */
function readWords(value: unknown): string[] | string {
  if (!Array.isArray(value) || !value.every((word): word is string => typeof word === 'string')) return 'Invalid list of words';
  if (value.length > LIMITS.words) return `A list can have up to ${LIMITS.words} words`;
  const words = new Set<string>();
  for (const entry of value) {
    if (entry.length > LIMITS.wordLength * 4) return `Words and phrases can have up to ${LIMITS.wordLength} characters`;
    const word = entry.replace(/\s+/g, ' ').trim();
    if (!word) continue;
    if (word.length > LIMITS.wordLength) return `Words and phrases can have up to ${LIMITS.wordLength} characters`;
    const pattern = readPattern(word);
    if (typeof pattern === 'string') return pattern;
    words.add(word);
  }
  return [...words];
}

function readWordsConfig(config: Payload): WordsConfig | string {
  const words = readWords(config.words);
  if (typeof words === 'string') return words;
  const allowed = readWords(config.allowed ?? []);
  if (typeof allowed === 'string') return allowed;
  return words.length ? { words, allowed, check_names: config.check_names === true } : 'Enter at least one word';
}

/** Null if it is off, undefined if it is nonsense. */
const readLimit = (value: unknown, min: number, max: number): number | null | undefined => value === null || value === undefined ? null : readInteger(value, min, max);
const readRate = (value: unknown): Rate | null | undefined => {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return undefined;
  const count = readInteger(value.count, 1, LIMITS.count);
  const seconds = readInteger(value.seconds, 1, LIMITS.seconds);
  return count === undefined || seconds === undefined ? undefined : { count, seconds };
};

function readSpamConfig(config: Payload): SpamConfig | string {
  const flood = readRate(config.flood);
  const repeats = readRate(config.repeats);
  if (flood === undefined || repeats === undefined) return `Limits can be 1 to ${LIMITS.count} messages in up to ${LIMITS.seconds / 60} minutes`;
  const mentions = readLimit(config.mentions, 0, LIMITS.perMessage);
  const emoji = readLimit(config.emoji, 0, LIMITS.perMessage);
  const lines = readLimit(config.lines, 1, LIMITS.perMessage);
  if (mentions === undefined || emoji === undefined || lines === undefined) return `Limits for one message can be up to ${LIMITS.perMessage}`;
  const capitals = readLimit(config.capitals, 10, 100);
  if (capitals === undefined) return 'The share of capital letters has to be 10 to 100 percent';
  const result = { flood, repeats, mentions, emoji, lines, capitals };
  return Object.values(result).some((entry) => entry !== null) ? result : 'Turn on at least one of the checks';
}

function readLinksConfig(config: Payload): LinksConfig | string {
  if (config.only !== 'all' && config.only !== 'invites') return 'Invalid kind of links';
  const entries = config.allowed_hosts ?? [];
  if (!Array.isArray(entries) || entries.length > LIMITS.hosts) return `Up to ${LIMITS.hosts} addresses can be allowed`;
  const hosts = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== 'string' || entry.length > 2048) return 'Invalid address';
    if (!entry.trim()) continue;
    const host = readAllowedHost(entry);
    if (!host) return `“${entry.trim().slice(0, 100)}” is not an address`;
    hosts.add(host);
  }
  return { only: config.only, allowed_hosts: [...hosts] };
}

const readers = { words: readWordsConfig, spam: readSpamConfig, links: readLinksConfig };
export const isAutomodKind = (value: unknown): value is AutomodKind => typeof value === 'string' && Object.hasOwn(readers, value);

/** What a rule looks for, or what is wrong with it. */
export const readConfig = (kind: AutomodKind, config: unknown) => isRecord(config) ? readers[kind](config) : 'Invalid rule';
