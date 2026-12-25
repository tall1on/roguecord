import { createHash } from 'node:crypto';
import { MIN_LETTERS_FOR_CAPITALS, type Rate } from './rules';
import { fold } from './text';

const MENTION = /<@[&!]?[\w-]{1,64}>|@(?:everyone|here)(?![\p{L}\p{N}_])/gu;
const CUSTOM_EMOJI = /<a?:\w{1,64}:[\w-]{1,64}>/g;
const EMOJI = /(?![©®™])\p{Extended_Pictographic}(?:[\ufe0f\u{1f3fb}-\u{1f3ff}]|\u200d\p{Extended_Pictographic})*|[\u{1f1e6}-\u{1f1ff}]{2}|[0-9#*]\ufe0f?\u20e3/gu;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;
export const countMentions = (text: string) => count(text, MENTION);
export const countEmoji = (text: string) => count(text, EMOJI) + count(text, CUSTOM_EMOJI);
export const countLines = (text: string) => text.trim().split('\n').length;

/** In percent, or 0 for texts that are too short to say. Addresses and mentions are not written by hand. */
export function shareOfCapitals(text: string): number {
  const written = text.replace(/\b\w{1,10}:\/\/\S+|<[^<>\s]{1,140}>/g, ' ');
  const capitals = count(written, /\p{Lu}/gu);
  const letters = capitals + count(written, /\p{Ll}/gu);
  return letters < MIN_LETTERS_FOR_CAPITALS ? 0 : capitals / letters * 100;
}

/** The same for texts that differ only in capitals, accents, spaces or signs. Null if there is no text. */
export const fingerprint = (text: string): string | null => {
  const written = text.trim();
  if (!written) return null;
  return createHash('sha1').update(fold(written).replace(/[^\p{L}\p{N}]+/gu, '') || written).digest('base64');
};

type Post = { at: number; channelId: string; text: string | null };

/** What members wrote lately. It keeps as little as the rules need, and forgets whoever is quiet. */
export class RecentPosts {
  private readonly byMember = new Map<string, Post[]>();

  constructor(private readonly maxMembers = 10_000, private readonly maxPosts = 100) {}

  /** Notes a post and returns all of this member that are younger than `keepMs`, this one included. */
  add(userId: string, post: Post, keepMs: number): readonly Post[] {
    const since = post.at - keepMs;
    const posts = [...(this.byMember.get(userId) ?? []).filter(({ at }) => at > since), post].slice(-this.maxPosts);
    // Whoever wrote last is at the end, so the quiet ones are at the start.
    this.byMember.delete(userId);
    this.byMember.set(userId, posts);
    for (const [id, others] of this.byMember) {
      if (this.byMember.size <= this.maxMembers && others.at(-1)!.at > since) break;
      this.byMember.delete(id);
    }
    return posts;
  }

  forget(userId: string): void { this.byMember.delete(userId); }
  get size(): number { return this.byMember.size; }
}

/** Whether the newest of these posts is one too many. */
export const exceeds = (posts: readonly Post[], { count: allowed, seconds }: Rate): boolean => {
  const since = (posts.at(-1)?.at ?? 0) - seconds * 1000;
  return posts.filter(({ at }) => at > since).length > allowed;
};
export type { Post };
