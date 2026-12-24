import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Images and videos load without a login, so the link itself proves that a member got it from this server.
// Clients ask for messages again after a restart, so the secret does not need to outlive the process.
const secret = randomBytes(32);
const dayMs = 24 * 60 * 60 * 1000;

const sign = (path: string, expires: number) => createHmac('sha256', secret).update(`${expires}:${path}`).digest('base64url');

/** Adds a signature that stays valid for at least a week. It is the same all day, so browsers can cache the file. */
export function signFilePath(path: string, now = Date.now()): string {
  const expires = (Math.floor(now / dayMs) + 8) * dayMs;
  return `${path}?e=${expires}&s=${sign(path, expires)}`;
}

export function hasValidFileSignature(url: URL, now = Date.now()): boolean {
  const expires = Number(url.searchParams.get('e'));
  if (!Number.isSafeInteger(expires) || expires < now) return false;
  const given = Buffer.from(url.searchParams.get('s') || '');
  const expected = Buffer.from(sign(url.pathname, expires));
  return given.length === expected.length && timingSafeEqual(given, expected);
}
