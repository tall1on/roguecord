import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Pictures that somebody else chose the address of. Members never load them from there, because that would tell strangers
// their IP address and when they read a message. They ask this server instead, which only fetches what it signed itself.

// Clients ask for messages again after a restart, so the secret does not need to outlive the process.
const secret = randomBytes(32);
const sign = (address: string) => createHmac('sha256', secret).update(address).digest('base64url').slice(0, 32);

export const isPictureAddress = (address: string): boolean => /^https?:\/\//i.test(address);

/** Where clients load a remote picture. It stays the same, so browsers can keep the picture. */
export const pictureUrl = (address: string): string => `/remote-pictures/${sign(address)}/${Buffer.from(address).toString('base64url')}`;

/** The address in a path made by `pictureUrl`, or null if this server did not make it. */
export function readPicturePath(path: string): string | null {
  const [, given = '', encoded = ''] = /^\/remote-pictures\/([\w-]{32})\/([\w-]{1,3000})$/.exec(path) ?? [];
  if (!encoded) return null;
  const address = Buffer.from(encoded, 'base64url').toString();
  return timingSafeEqual(Buffer.from(given), Buffer.from(sign(address))) ? address : null;
}

export const webhookAvatarUrl = (webhookId: string, version: string): string => `/webhook-avatars/${webhookId}/${version}`;

export const PICTURE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' } as const;
export type PictureType = keyof typeof PICTURE_EXTENSIONS;

/** Looks at the content, because names and headers can say anything. SVG is not a picture here: it can contain scripts. */
export function pictureType(data: Buffer): PictureType | null {
  if (data.length < 12) return null;
  if (data.readUInt32BE(0) === 0x89504e47 && data.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  const head = data.toString('latin1', 0, 12);
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  return head.startsWith('RIFF') && head.endsWith('WEBP') ? 'image/webp' : null;
}
