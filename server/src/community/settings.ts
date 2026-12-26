/** Settings about new members. This file has no imports on purpose: the client uses it too. */

export type RaidSettings = {
  enabled: boolean;
  /** At most this many new members in this time. */
  members: number;
  seconds: number;
  reaction: 'alert' | 'pause';
  pause_minutes: number;
  alert_channel_id: string | null;
  /** Until when nobody new can join, in milliseconds since 1970. Also set by hand. */
  paused_until: number | null;
};

export type RulesSettings = {
  enabled: boolean;
  rules: string[];
  /** Goes up with every change, so that nobody accepts rules they did not see. */
  version: number;
};

export type Choice = { id: string; label: string; description: string; role_ids: string[]; channel_ids: string[] };
export type Question = { id: string; title: string; multiple: boolean; required: boolean; choices: Choice[] };
export type QuestionsSettings = { enabled: boolean; questions: Question[] };

export type RecommendedChannel = { id: string; description: string };
export type WelcomeSettings = {
  /** The message in the welcome channel, which is chosen in the general settings. */
  message_enabled: boolean;
  /** Null for the usual one. {user} and {server} are replaced by the names. */
  message: string | null;
  window_enabled: boolean;
  description: string;
  channels: RecommendedChannel[];
};

export const COMMUNITY_LIMITS = {
  raidMembers: 500,
  raidSeconds: 3600,
  pauseMinutes: 7 * 24 * 60,
  rules: 20,
  ruleLength: 500,
  questions: 5,
  title: 100,
  choices: 15,
  label: 50,
  choiceDescription: 100,
  perChoice: 5,
  message: 500,
  description: 500,
  channels: 5,
  channelDescription: 100
} as const;

export const DEFAULT_WELCOME_MESSAGE = 'Welcome {user} to the server!';

/** How a server without any of these settings behaves: as it did before they existed. */
export const DEFAULT_RAID: RaidSettings = {
  enabled: false, members: 10, seconds: 60, reaction: 'alert', pause_minutes: 30, alert_channel_id: null, paused_until: null
};
export const DEFAULT_RULES: RulesSettings = { enabled: false, rules: [], version: 0 };
export const DEFAULT_QUESTIONS: QuestionsSettings = { enabled: false, questions: [] };
export const DEFAULT_WELCOME: WelcomeSettings = { message_enabled: true, message: null, window_enabled: false, description: '', channels: [] };

/** What the signed-in member still has to do or can choose. The server sends it, and again when it changes. */
export type CommunityState = {
  /** Only until they accepted them. */
  rules: { version: number; rules: string[] } | null;
  questions: {
    /** Whether they were asked when they joined and did not answer yet. */
    pending: boolean;
    questions: Question[];
    /** The ids of the chosen choices. */
    answers: string[];
  } | null;
  /** Only until they closed it. */
  welcome: { description: string; channels: RecommendedChannel[] } | null;
  /** Only for those who manage AutoMod. */
  joining_paused_until?: number | null;
};
