import type { IncomingMessage, ServerResponse } from 'node:http';

/** A request that cannot be answered, with the status and what to tell the sender. */
export class HttpProblem extends Error {
  constructor(readonly status: number, message: string, readonly code = 0, readonly details: Record<string, unknown> = {}) {
    super(message);
  }
}

export const sendJson = (res: ServerResponse, status: number, body: object, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};

/** For an answer before the whole body arrived. The rest is not wanted, but closing at once would lose the answer. */
export function skipRestOfBody(req: IncomingMessage): void {
  if (req.complete) return;
  const timer = setTimeout(() => req.destroy(), 2000).unref();
  req.on('error', () => {}).on('close', () => clearTimeout(timer)).resume();
}

/** Reads a body into memory, but never more than `limit` bytes and not for longer than `timeMs`. */
export function readBody(req: IncomingMessage, limit: number, timeMs: number): Promise<Buffer> {
  const tooLarge = () => new HttpProblem(413, 'Request entity too large', 40005);
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > limit) return reject(tooLarge());
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (result: Buffer | Error) => {
      clearTimeout(timer);
      req.off('data', onData).off('end', onEnd).off('error', finish).off('close', onClose);
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) finish(tooLarge());
      else chunks.push(chunk);
    };
    const onEnd = () => finish(Buffer.concat(chunks));
    const onClose = () => finish(new HttpProblem(400, 'The request ended early'));
    const timer = setTimeout(() => finish(new HttpProblem(408, 'The request took too long')), timeMs);
    req.on('data', onData).on('end', onEnd).on('error', finish).on('close', onClose);
  });
}
