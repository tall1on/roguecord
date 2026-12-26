import type { IncomingHttpHeaders } from 'node:http';
import { isObject } from '../messages/richEmbeds';

/**
 * The Model Context Protocol over HTTP, as far as a server with nothing but tools needs it. The current version describes
 * itself in every request. Older ones begin with `initialize`, and need no session here either, because nothing depends on
 * earlier requests. https://modelcontextprotocol.io/specification
 */

const MODERN = '2026-07-28';
const OLDER = ['2025-11-25', '2025-06-18'];
export const PROTOCOL_VERSIONS = [MODERN, ...OLDER];

const META = 'io.modelcontextprotocol/';
const CACHE_MS = 60 * 60_000;

export type ToolAnswer = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };
export type ToolServer = {
  info: { name: string; title: string; version: string };
  /** What an assistant should know before it uses the tools. */
  instructions: string;
  tools: ReadonlyArray<{ name: string }>;
  call(name: string, input: Record<string, unknown>): Promise<ToolAnswer>;
};

type Id = string | number;
export type Answer = { status: number; body?: object };

const CODES = { invalidRequest: -32600, unknownMethod: -32601, invalidParams: -32602, headerMismatch: -32020, unsupportedVersion: -32022 } as const;

/** An answer that something is wrong. Without an id if it is not known which request it is about. */
export const protocolError = (status: number, code: number, message: string, id?: Id, data?: object): Answer =>
  ({ status, body: { jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message, ...(data ? { data } : {}) } } });

/** Values that do not fit into a header arrive encoded. */
function headerText(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const encoded = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(value)?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, 'base64').toString('utf8');
}

/** What is wrong with a request of the current version, which says some things in the headers too. Null if nothing is. */
function findProblem(headers: IncomingHttpHeaders, method: string, params: Record<string, unknown>, id: Id): Answer | null {
  const mismatch = (message: string) => protocolError(400, CODES.headerMismatch, `Header mismatch: ${message}`, id);
  const version = headers['mcp-protocol-version'];
  const meta = isObject(params._meta) ? params._meta : {};
  const wanted = meta[`${META}protocolVersion`];
  if (version === undefined) return mismatch('MCP-Protocol-Version is missing');
  if (wanted !== undefined && wanted !== version) return mismatch('MCP-Protocol-Version does not match the request');
  if (version !== MODERN) {
    return protocolError(400, CODES.unsupportedVersion, 'Unsupported protocol version', id, { supported: PROTOCOL_VERSIONS, requested: version });
  }
  if (wanted === undefined || !isObject(meta[`${META}clientCapabilities`])) {
    return protocolError(400, CODES.invalidParams, `_meta needs ${META}protocolVersion and ${META}clientCapabilities`, id);
  }
  if (headers['mcp-method'] !== method) return mismatch('Mcp-Method does not match the request');
  if (method === 'tools/call' && headerText(headers['mcp-name']) !== params.name) return mismatch('Mcp-Name does not match the request');
  return null;
}

/** Answers one message that was sent to the server. */
export async function answerMessage(headers: IncomingHttpHeaders, message: unknown, server: ToolServer): Promise<Answer> {
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return protocolError(400, CODES.invalidRequest, 'Send one JSON-RPC request');
  }
  const { method } = message;
  // Notifications say nothing that matters here.
  if (message.id === undefined) return { status: 202 };
  if (typeof message.id !== 'string' && !Number.isSafeInteger(message.id)) return protocolError(400, CODES.invalidRequest, 'The id must be a string or an integer');
  const id = message.id as Id;
  if (message.params !== undefined && !isObject(message.params)) return protocolError(400, CODES.invalidParams, 'The params must be an object', id);
  const params = message.params ?? {};

  const version = headers['mcp-protocol-version'];
  const isModern = method !== 'initialize' && !(typeof version === 'string' && OLDER.includes(version));
  const problem = isModern ? findProblem(headers, method, params, id) : null;
  if (problem) return problem;

  const complete = (result: object): Answer => ({
    status: 200,
    body: { jsonrpc: '2.0', id, result: isModern ? { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: server.info } } : result }
  });
  const cached = isModern ? { ttlMs: CACHE_MS, cacheScope: 'private' } : {};
  const about = { capabilities: { tools: {} }, instructions: server.instructions };

  switch (method) {
    case 'tools/list':
      return complete({ tools: server.tools, ...cached });
    case 'tools/call': {
      const { name, arguments: input = {} } = params;
      if (!server.tools.some((tool) => tool.name === name)) return protocolError(200, CODES.invalidParams, `Unknown tool: ${String(name).slice(0, 100)}`, id);
      if (!isObject(input)) return protocolError(200, CODES.invalidParams, 'The arguments must be an object', id);
      return complete(await server.call(name as string, input));
    }
    case 'server/discover':
      if (isModern) return complete({ supportedVersions: PROTOCOL_VERSIONS, ...about, ...cached });
      break;
    case 'initialize': {
      const wanted = params.protocolVersion;
      return complete({ protocolVersion: typeof wanted === 'string' && OLDER.includes(wanted) ? wanted : OLDER[0], serverInfo: server.info, ...about });
    }
    case 'ping':
      if (!isModern) return complete({});
  }
  // Older clients take every other status for a broken connection.
  return protocolError(isModern ? 404 : 200, CODES.unknownMethod, `Method not found: ${method.slice(0, 100)}`, id);
}
