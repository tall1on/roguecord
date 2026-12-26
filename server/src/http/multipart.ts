import { HttpProblem } from './body';

export type FormPart = { name: string; fileName: string | null; type: string | null; data: Buffer };

const MAX_PARTS = 32;
const MAX_PART_HEADER_BYTES = 8 * 1024;
const LINE = Buffer.from('\r\n');
const HEADER_END = Buffer.from('\r\n\r\n');

const broken = (what: string) => new HttpProblem(400, `Broken multipart form: ${what}`, 50109);

/** The boundary a Content-Type names, or null if it is not multipart. */
export function readBoundary(contentType: string): string | null {
  if (!/^multipart\/form-data\s*;/i.test(contentType)) return null;
  const match = /;\s*boundary=(?:"([^"\r\n]{1,70})"|([^\s;"]{1,70}))/i.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

/** A parameter such as `filename` of a Content-Disposition. Browsers write quotes in it as %22, other programs as \". */
function readParameter(header: string, name: string): string | null {
  const encoded = new RegExp(`;\\s*${name}\\*=utf-8'[^']*'([^;\\s]+)`, 'i').exec(header)?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded); } catch { /* The plain one can still be right. */ }
  }
  const match = new RegExp(`;\\s*${name}=(?:"((?:[^"\\\\]|\\\\.)*)"|([^;\\s]+))`, 'i').exec(header);
  return match ? match[1]?.replace(/\\(["\\])/g, '$1').replace(/%22/g, '"') ?? match[2] ?? null : null;
}

function readHeaders(text: string): Omit<FormPart, 'data'> {
  const headers = new Map(text.split('\r\n').map((line): [string, string] => {
    const colon = line.indexOf(':');
    return [line.slice(0, Math.max(colon, 0)).trim().toLowerCase(), line.slice(colon + 1).trim()];
  }));
  const disposition = headers.get('content-disposition') ?? '';
  const name = /^form-data\s*;/i.test(disposition) ? readParameter(disposition, 'name') : null;
  if (!name) throw broken('a part has no name');
  return { name, fileName: readParameter(disposition, 'filename'), type: headers.get('content-type')?.slice(0, 200) || null };
}

/** Takes a complete multipart body apart. The parts share the memory of the body. */
export function parseMultipart(body: Buffer, boundary: string): FormPart[] {
  const delimiter = Buffer.from(`--${boundary}`);
  const separator = Buffer.concat([LINE, delimiter]);
  const parts: FormPart[] = [];
  let position = body.subarray(0, delimiter.length).equals(delimiter) ? delimiter.length : -1;
  if (position < 0) {
    const start = body.indexOf(separator);
    if (start < 0) throw broken('the boundary is missing');
    position = start + separator.length;
  }
  for (;;) {
    if (body.toString('latin1', position, position + 2) === '--') return parts;
    // Spaces after the boundary are allowed.
    while (body[position] === 0x20 || body[position] === 0x09) position++;
    if (!body.subarray(position, position + 2).equals(LINE)) throw broken('a boundary has no end');
    if (parts.length >= MAX_PARTS) throw broken('too many parts');
    const headerEnd = body.subarray(position, position + MAX_PART_HEADER_BYTES).indexOf(HEADER_END);
    if (headerEnd < 0) throw broken('a part has no content');
    const headers = readHeaders(body.toString('utf8', position + 2, position + headerEnd));
    const start = position + headerEnd + HEADER_END.length;
    // The line break before the boundary belongs to it, also when the part is empty.
    const end = body.indexOf(separator, start - LINE.length);
    if (end < 0) throw broken('the end is missing');
    parts.push({ ...headers, data: body.subarray(start, Math.max(start, end)) });
    position = end + separator.length;
  }
}
