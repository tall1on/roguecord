/** AutoMod rules. This file has no imports on purpose: the client uses it too. */

export type WordsConfig = {
  /** Words and phrases. A * at the start or end stands for any letters. */
  words: string[];
  /** What is fine although it contains one of the words. */
  allowed: string[];
  /** Whether usernames and nicknames are checked too. */
  check_names: boolean;
};

/** At most this many in this time. */
export type Rate = { count: number; seconds: number };

/** Null turns a check off. */
export type SpamConfig = {
  flood: Rate | null;
  /** The same text, in any channel. */
  repeats: Rate | null;
  mentions: number | null;
  emoji: number | null;
  lines: number | null;
  /** The share of capital letters, in percent. */
  capitals: number | null;
};

export type LinksConfig = { only: 'all' | 'invites'; allowed_hosts: string[] };

type RuleBase = {
  id: string;
  name: string;
  enabled: boolean;
  exempt_role_ids: string[];
  exempt_channel_ids: string[];
  block: boolean;
  alert_channel_id: string | null;
  timeout_seconds: number | null;
  /** What the member reads instead of the usual reason. */
  message: string | null;
};
export type AutomodRule = RuleBase & (
  | { kind: 'words'; config: WordsConfig }
  | { kind: 'spam'; config: SpamConfig }
  | { kind: 'links'; config: LinksConfig }
);
export type AutomodKind = AutomodRule['kind'];

/** Sent instead of a channel that whoever edits the rule cannot see. Sending it back keeps that channel. */
export const HIDDEN_CHANNEL = 'hidden';

export const AUTOMOD_LIMITS = {
  rules: 30,
  name: 60,
  message: 200,
  words: 5000,
  wordLength: 60,
  /** Of all rules together. */
  characters: 200_000,
  hosts: 200,
  exempt: 100,
  count: 50,
  seconds: 3600,
  perMessage: 200,
  minTimeout: 60,
  maxTimeout: 28 * 24 * 60 * 60
} as const;

/** Fewer letters than this say nothing about capitals. */
export const MIN_LETTERS_FOR_CAPITALS = 10;

export const DEFAULT_CONFIGS: { words: WordsConfig; spam: SpamConfig; links: LinksConfig } = {
  words: { words: [], allowed: [], check_names: false },
  spam: { flood: { count: 6, seconds: 5 }, repeats: { count: 3, seconds: 60 }, mentions: 8, emoji: null, lines: null, capitals: null },
  links: { only: 'all', allowed_hosts: [] }
};
