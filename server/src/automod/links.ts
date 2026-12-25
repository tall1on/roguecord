import type { LinksConfig } from './rules';

type Link = { host: string; path: string };

const INVISIBLE = /[\p{Cf}\u034f\u3164\uffa0]/gu;
const AFTER_SCHEME = /[^\s<>/\\?#]+/y;
const REST = /[^\s<>]*/y;
const MAX_PATH_LENGTH = 300;
const TRAILING = /[)\].,;:!'"*_~|`>]+$/;
const PLAIN_HOST = /^(?:(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}|\d{1,3}(?:\.\d{1,3}){3}|localhost)(?::\d{1,5})?$/u;
const MAX_HOST_LENGTH = 255;

/** The host as a browser reads it, whatever comes before an @ and however it is written. */
export const readHost = (authority: string): string | null => {
  try {
    return new URL(`http://${authority}`).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '') || null;
  } catch {
    return null;
  }
};

const readAt = (pattern: RegExp, text: string, at: number): string => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? '';
};
const isHostCharacter = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}.:-]/u.test(char);

/**
 * Links that can be clicked, and addresses without `https://` as long as something follows after a slash or they begin
 * with www. A name with a dot alone can be anything, such as the name of a file.
 */
export function findLinks(content: string): Link[] {
  const text = content.normalize('NFKC').replace(INVISIBLE, '');
  const links: Link[] = [];
  const add = (authority: string, path: string) => {
    const written = authority.startsWith('[') ? authority : authority.replace(TRAILING, '');
    if (written) links.push({ host: readHost(written) ?? written.toLowerCase(), path });
  };
  /** Where the path of the last link ends. Until there, only whole addresses count. */
  let pathEnd = 0;
  const readPath = (from: number): string => {
    if (from >= pathEnd) pathEnd = from + readAt(REST, text, from).length;
    return text.slice(from, Math.min(pathEnd, from + MAX_PATH_LENGTH));
  };
  for (let slash = text.indexOf('/'); slash >= 0; slash = text.indexOf('/', slash + 1)) {
    if (text[slash - 1] === ':' && text[slash + 1] === '/') {
      const authority = readAt(AFTER_SCHEME, text, slash + 2);
      slash += 1 + authority.length;
      add(authority, readPath(slash + 1));
    } else if (slash >= pathEnd) {
      let start = slash;
      while (slash - start < MAX_HOST_LENGTH && isHostCharacter(text[start - 1])) start--;
      const host = text.slice(start, slash);
      if (PLAIN_HOST.test(host)) add(host, readPath(slash));
    }
  }
  for (const [host] of text.matchAll(/(?<![\p{L}\p{N}./@-])www\.[^\s<>/\\?#]+(?=[\s<>\\?#]|$)/giu)) if (host.length <= MAX_HOST_LENGTH) add(host, '');
  return links;
}

const INVITE_HOSTS = new Set(['discord.gg', 'dsc.gg', 'discord.me', 'discord.io', 'discord.li', 'invite.gg']);

/** Of Discord, or of any server of this app. */
const isInvite = ({ host, path }: Link): boolean => {
  const name = host.replace(/^www\./, '');
  if (INVITE_HOSTS.has(name)) return /^\/+[^\s/]/.test(path);
  return /^\/+invite\/+[a-z0-9-]{2,}/i.test(path);
};

/** An entry allows its subdomains too. */
const isAllowed = (host: string, allowed: readonly string[]) => allowed.some((entry) => host === entry || host.endsWith(`.${entry}`));

/** The host of the first link that is not allowed. */
export const findForbiddenLink = (links: readonly Link[], { only, allowed_hosts }: LinksConfig): string | null =>
  links.find((link) => (only === 'all' || isInvite(link)) && !isAllowed(link.host, allowed_hosts))?.host ?? null;

/** What somebody entered as an allowed address: only its host counts. */
export const readAllowedHost = (value: string): string | null => {
  const authority = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^\s/\\?#]+)/i.exec(value.trim())?.[1];
  const host = authority && authority.length <= MAX_HOST_LENGTH ? readHost(authority) : null;
  return host && (PLAIN_HOST.test(host) || host.includes(':')) ? host : null;
};
