import fs from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { getWebhookAvatar } from '../models';
import { PICTURE_EXTENSIONS, pictureType, readPicturePath } from '../pictures';
import { getRemotePicture } from '../remotePictures';

const sendPicture = (res: ServerResponse, data: Buffer, type: string) => {
  res.writeHead(200, {
    'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'private, max-age=604800, immutable',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox"
  });
  res.end(data);
};

const sendNothing = (res: ServerResponse) => {
  res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'private, max-age=60' });
  res.end('Not Found');
};

/** Serves pictures of webhooks and of embeds. False if it is another address. */
export async function handlePictureRequest(res: ServerResponse, pathname: string): Promise<boolean> {
  try {
    const [, webhookId] = /^\/webhook-avatars\/([\w-]{1,64})\/[0-9a-f]{16}$/.exec(pathname) ?? [];
    if (webhookId) {
      const avatar = await getWebhookAvatar(webhookId);
      if (avatar && avatar.mimeType in PICTURE_EXTENSIONS) sendPicture(res, avatar.data, avatar.mimeType);
      else sendNothing(res);
      return true;
    }
    if (!pathname.startsWith('/remote-pictures/')) return false;
    const address = readPicturePath(pathname);
    const file = address && await getRemotePicture(address);
    const data = file ? await fs.readFile(path.resolve(file)) : null;
    const type = data && pictureType(data);
    if (data && type) sendPicture(res, data, type);
    else sendNothing(res);
  } catch (error) {
    console.error('Could not serve a picture:', error);
    if (res.headersSent) res.destroy();
    else sendNothing(res);
  }
  return true;
}
