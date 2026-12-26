import { findForbiddenLink, findLinks } from './links';
import type { AutomodRule, SpamConfig } from './rules';
import { countEmoji, countLines, countMentions, exceeds, type Post, shareOfCapitals } from './spam';
import { readingsOf, splitName } from './text';
import { readPattern, WordMatcher, type WordPattern } from './words';

/** `found` is the word or address, for people who edit the rules. */
export type Hit = { rule: AutomodRule; reason: string; found: string | null };

type RuleOf<K extends AutomodRule['kind']> = Extract<AutomodRule, { kind: K }>;
type Applies = (rule: AutomodRule) => boolean;

export type CheckedText = {
  content: string;
  fileNames?: readonly string[];
  /** What the member wrote lately, this text at the end. Without it, only the text itself is checked. */
  posts?: readonly Post[];
};

/** Members and places have ids that could contain anything. */
const IDS = /<(?:@[&!]?|#)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}>/g;
/** Everybody reads only the name of a custom emoji. */
const EMOJI = /<a?:(\w{2,32}):[\w-]{1,64}>/g;
const MAX_FILE_NAMES_LENGTH = 10_000;

const patterns = (words: readonly string[]) => words.map(readPattern).filter((entry): entry is WordPattern => typeof entry !== 'string');

function findSpam(config: SpamConfig, content: string, posts: readonly Post[] | undefined): string | null {
  if (posts && config.flood && exceeds(posts, config.flood)) return 'You are sending messages too quickly. Wait a moment';
  const text = posts?.at(-1)?.text;
  if (posts && text && config.repeats && exceeds(posts.filter((post) => post.text === text), config.repeats)) return 'You already sent this several times';
  if (config.mentions !== null && countMentions(content) > config.mentions) return `Your message mentions too many people. ${config.mentions} are fine`;
  if (config.emoji !== null && countEmoji(content) > config.emoji) return `Your message has too many emoji. ${config.emoji} are fine`;
  if (config.lines !== null && countLines(content) > config.lines) return `Your message has too many lines. ${config.lines} are fine`;
  if (config.capitals !== null && shareOfCapitals(content) >= config.capitals) return 'Your message has too many capital letters';
  return null;
}

/** Prepares rules once, so that checking a message takes no time worth mentioning. */
export function compileAutomod(rules: readonly AutomodRule[]) {
  const wordRules = rules.filter((rule): rule is RuleOf<'words'> => rule.kind === 'words');
  const nameRules = new Set<AutomodRule>(wordRules.filter(({ config }) => config.check_names));
  const matcher = new WordMatcher(wordRules.map(({ config }) => ({ words: patterns(config.words), allowed: patterns(config.allowed) })));
  const rates = rules.flatMap((rule) => rule.kind === 'spam' ? [rule.config.flood, rule.config.repeats] : []).filter((rate) => rate !== null);

  const findWords = (text: string, applies: Applies) => {
    const wanted = wordRules.map(applies);
    return wanted.includes(true) ? matcher.find(readingsOf(text), (list) => wanted[list]!) : new Map<number, string>();
  };

  return {
    rules,
    /** How long posts have to be remembered, or 0 if no rule asks for that. */
    keepMs: Math.max(0, ...rates.map(({ seconds }) => seconds)) * 1000,
    checksNames: nameRules.size > 0,

    check({ content, fileNames = [], posts }: CheckedText, applies: Applies): Hit[] {
      const names = fileNames.join('\n').slice(0, MAX_FILE_NAMES_LENGTH);
      const words = findWords(`${content.replace(IDS, ' ').replace(EMOJI, ' $1 ')}\n${names}`, applies);
      let links: ReturnType<typeof findLinks> | undefined;
      const hits: Hit[] = [];
      for (const rule of rules) {
        if (!applies(rule)) continue;
        let reason: string | null = null;
        let found: string | null = null;
        if (rule.kind === 'words') {
          found = words.get(wordRules.indexOf(rule)) ?? null;
          if (found !== null) reason = 'Your message contains a word that is not allowed here';
        } else if (rule.kind === 'links') {
          found = findForbiddenLink(links ??= findLinks(content), rule.config);
          if (found !== null) reason = rule.config.only === 'invites' ? 'Invites to other servers are not allowed here'
            : rule.config.allowed_hosts.length ? `Links to ${found.slice(0, 100)} are not allowed here` : 'Links are not allowed here';
        } else {
          reason = findSpam(rule.config, content, posts && rule.exempt_channel_ids.length
            ? posts.filter((post) => !rule.exempt_channel_ids.includes(post.channelId)) : posts);
        }
        if (reason !== null) hits.push({ rule, reason: rule.message ?? reason, found });
      }
      return hits;
    },

    checkName(name: string, applies: Applies): Hit | null {
      const [first] = findWords(`${name.slice(0, 256)} . ${splitName(name)}`, (rule) => nameRules.has(rule) && applies(rule));
      return first ? { rule: wordRules[first[0]]!, reason: 'This name is not allowed on this server', found: first[1] } : null;
    }
  };
}
export type Automod = ReturnType<typeof compileAutomod>;
