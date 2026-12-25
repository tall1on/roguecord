/** Finds out what files really are. The client uses this too, to prepare files the way the server wants them. */
import { EXPRESSION_RULES, type ExpressionKind, MAX_SOUND_SECONDS } from './rules';

export type CheckedMedia = { extension: 'png' | 'jpg' | 'gif' | 'webp' | 'wav'; mimeType: string; animated: boolean };
export type Picture = CheckedMedia & { width: number; height: number };

/** The only types these files are ever served with, whatever anybody claims they are. */
export const EXPRESSION_MIME_TYPES: Record<CheckedMedia['extension'], string> = {
  png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', wav: 'audio/wav'
};

const picture = (extension: CheckedMedia['extension'], width: number, height: number, animated: boolean): Picture =>
  ({ extension, mimeType: EXPRESSION_MIME_TYPES[extension], width, height, animated });
const text = (view: DataView, at: number, length = 4) => {
  let result = '';
  for (let index = at; index < Math.min(at + length, view.byteLength); index++) result += String.fromCharCode(view.getUint8(index));
  return result;
};

// Each reader follows the structure of the file to its end. Reading outside of the data throws, which means it is broken.

function readPng(view: DataView): Picture | null {
  if (text(view, 0, 8) !== '\x89PNG\r\n\x1a\n' || text(view, 12) !== 'IHDR') return null;
  let animated = false;
  let hasImage = false;
  for (let at = 8; ;) {
    const type = text(view, at + 4);
    if (type === 'acTL' && !hasImage) animated = view.getUint32(at + 8) > 1;
    if (type === 'IDAT') hasImage = true;
    at += 12 + view.getUint32(at);
    if (type === 'IEND') return hasImage && at === view.byteLength ? picture('png', view.getUint32(16), view.getUint32(20), animated) : null;
  }
}

function readJpeg(view: DataView): Picture | null {
  if (view.getUint16(0) !== 0xffd8) return null;
  for (let at = 2; ;) {
    if (view.getUint8(at) !== 0xff) return null;
    const marker = view.getUint8(at + 1);
    if (marker === 0xff) {
      at++;
      continue;
    }
    // The frame headers. The three left out are something else in between.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return picture('jpg', view.getUint16(at + 7), view.getUint16(at + 5), false);
    }
    const length = view.getUint16(at + 2);
    // The picture itself before its size, or a length that would never end.
    if (marker === 0xda || length < 2) return null;
    at += 2 + length;
  }
}

function readGif(view: DataView): Picture | null {
  if (!/^GIF8[79]a$/.test(text(view, 0, 6))) return null;
  const skipColors = (flags: number) => flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0;
  const skipBlocks = (at: number) => {
    for (let size = view.getUint8(at++); size; size = view.getUint8(at++)) at += size;
    return at;
  };
  let frames = 0;
  for (let at = 13 + skipColors(view.getUint8(10)); at < view.byteLength;) {
    const type = view.getUint8(at);
    if (type === 0x21) at = skipBlocks(at + 2);
    else if (type === 0x2c) {
      frames++;
      at = skipBlocks(at + 11 + skipColors(view.getUint8(at + 9)));
    } else break;
  }
  return frames ? picture('gif', view.getUint16(6, true), view.getUint16(8, true), frames > 1) : null;
}

function readWebp(view: DataView): Picture | null {
  if (text(view, 0) !== 'RIFF' || text(view, 8) !== 'WEBP' || view.getUint32(4, true) + 8 > view.byteLength) return null;
  const type = text(view, 12);
  if (type === 'VP8X') {
    const side = (at: number) => (view.getUint16(at, true) | view.getUint8(at + 2) << 16) + 1;
    return picture('webp', side(24), side(27), (view.getUint8(20) & 2) !== 0);
  }
  if (type === 'VP8L' && view.getUint8(20) === 0x2f) {
    const size = view.getUint32(21, true);
    return picture('webp', (size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1, false);
  }
  return type === 'VP8 ' && text(view, 23, 3) === '\x9d\x01\x2a'
    ? picture('webp', view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff, false) : null;
}

/** Seconds of a plain 16 bit WAV file, or null. It is the one format that plays everywhere and cannot lie about its length. */
function readWav(view: DataView): number | null {
  if (text(view, 0) !== 'RIFF' || text(view, 8) !== 'WAVE' || view.getUint32(4, true) + 8 !== view.byteLength) return null;
  if (text(view, 12) !== 'fmt ' || view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1 || text(view, 36) !== 'data') return null;
  const channels = view.getUint16(22, true);
  const rate = view.getUint32(24, true);
  const frame = channels * 2;
  const size = view.getUint32(40, true);
  if (channels < 1 || channels > 2 || rate < 8000 || rate > 48_000 || view.getUint16(34, true) !== 16) return null;
  if (view.getUint32(28, true) !== rate * frame || view.getUint16(32, true) !== frame || size !== view.byteLength - 44 || size % frame) return null;
  return size / frame / rate;
}

const viewOf = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

/** What picture this is, or null if it is none of those that can be used. */
export function inspectPicture(data: Uint8Array): Picture | null {
  try {
    const view = viewOf(data);
    const found = readPng(view) ?? readJpeg(view) ?? readGif(view) ?? readWebp(view);
    return found?.width && found.height ? found : null;
  } catch {
    return null;
  }
}

function inspectSound(data: Uint8Array): number | null {
  try {
    return readWav(viewOf(data));
  } catch {
    return null;
  }
}

/** Returns why a file cannot be used if it is not what this kind needs. */
export function checkMedia(kind: ExpressionKind, data: Uint8Array): CheckedMedia | string {
  const rule = EXPRESSION_RULES[kind];
  if (!data.length) return 'The file is empty';
  if (data.length > rule.bytes) return `The file can have at most ${rule.bytes / 1024} KB`;
  if (kind === 'sound') {
    const seconds = inspectSound(data);
    if (seconds === null) return 'This is not a sound';
    if (seconds === 0) return 'The sound is empty';
    if (seconds > MAX_SOUND_SECONDS) return `Sounds can take at most ${MAX_SOUND_SECONDS} seconds`;
    return { extension: 'wav', mimeType: EXPRESSION_MIME_TYPES.wav, animated: false };
  }
  const found = inspectPicture(data);
  if (!found) return 'Only PNG, JPG, GIF and WebP pictures can be used';
  if (Math.max(found.width, found.height) > rule.maxSide) return `The picture can be at most ${rule.maxSide} pixels wide and high`;
  return { extension: found.extension, mimeType: found.mimeType, animated: found.animated };
}
