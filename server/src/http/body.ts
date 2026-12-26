import type { IncomingMessage } from 'node:http';

/** A request that cannot be answered, with the status and what to tell the sender. */
export class HttpProblem extends Error {
  constructor(readonly status: number, message: string, readonly code = 0, readonly details: Record<string, unknown> = {}) {
    super(message);
  }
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
