import crypto from 'node:crypto';

const COST = { N: 16384, r: 8, p: 1 };

const derive = (secret: string, salt: Buffer, length: number, cost: typeof COST) => new Promise<Buffer>((resolve, reject) => {
  // The same password can be typed as different characters, depending on the system.
  crypto.scrypt(secret.normalize('NFKC'), salt, length, cost, (error, key) => error ? reject(error) : resolve(key));
});

/** For passwords and keys: the result can be stored, and does not reveal them. */
export async function hashSecret(secret: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await derive(secret, salt, 32, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt = '', hash = ''] = stored.split('$');
  const expected = Buffer.from(hash, 'base64url');
  if (scheme !== 'scrypt' || !expected.length) return false;
  const key = await derive(secret, Buffer.from(salt, 'base64url'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(key, expected);
}

/** For what a program sends instead of a password. Nobody can guess 256 random bits, so a fast hash is enough. */
export const createToken = (): string => crypto.randomBytes(32).toString('base64url');

export const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

export const isToken = (token: string, storedHash: string): boolean =>
  crypto.timingSafeEqual(Buffer.from(hashToken(token)), Buffer.from(storedHash.padEnd(64).slice(0, 64)));

/** No letters and digits that look alike, 5 bits each. */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const randomCode = (length: number): string => [...crypto.randomBytes(length)].map((byte) => ALPHABET[byte % 32]).join('');
