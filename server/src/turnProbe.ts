import crypto from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import net from 'node:net';
import { getClientIceConfig, type IceServerConfig } from './turn';

const MAGIC_COOKIE = 0x2112a442;

const ATTR = {
  USERNAME: 0x0006,
  MESSAGE_INTEGRITY: 0x0008,
  ERROR_CODE: 0x0009,
  LIFETIME: 0x000d,
  REALM: 0x0014,
  NONCE: 0x0015,
  XOR_RELAYED_ADDRESS: 0x0016,
  REQUESTED_TRANSPORT: 0x0019,
  XOR_MAPPED_ADDRESS: 0x0020,
  SOFTWARE: 0x8022,
} as const;

const MESSAGE_TYPE = {
  ALLOCATE_REQUEST: 0x0003,
  ALLOCATE_SUCCESS: 0x0103,
  ALLOCATE_ERROR: 0x0113,
  REFRESH_REQUEST: 0x0004,
  REFRESH_SUCCESS: 0x0104,
  REFRESH_ERROR: 0x0114,
} as const;

const REQUEST_TIMEOUT_MS = 3000;

type ParsedStunMessage = {
  type: number;
  txid: Buffer;
  attrs: Map<number, Buffer[]>;
};

type TurnTarget = {
  host: string;
  port: number;
};

const parseTurnUrl = (rawUrl: string): TurnTarget | null => {
  const match = rawUrl.match(/^turn:(?:[^@/]+@)?(\[[^\]]+\]|[^:?]+)(?::(\d+))?/i);
  if (!match?.[1]) {
    return null;
  }
  const host = match[1].replace(/^\[|\]$/g, '');
  const port = match[2] ? Number.parseInt(match[2], 10) : 3478;
  if (!host || !Number.isFinite(port) || port <= 0 || port > 65535) {
    return null;
  }
  return { host, port };
};

const buildAttribute = (type: number, value: Buffer): Buffer => {
  const paddedLength = Math.ceil(value.length / 4) * 4;
  const attribute = Buffer.alloc(4 + paddedLength);
  attribute.writeUInt16BE(type, 0);
  attribute.writeUInt16BE(value.length, 2);
  value.copy(attribute, 4);
  return attribute;
};

const buildStunMessage = (type: number, txid: Buffer, attributes: Buffer[], integrityKey?: Buffer): Buffer => {
  const attributesBuffer = Buffer.concat(attributes);
  const header = Buffer.alloc(20);
  const finalLength = attributesBuffer.length + (integrityKey ? 24 : 0);
  header.writeUInt16BE(type, 0);
  header.writeUInt16BE(finalLength, 2);
  header.writeUInt32BE(MAGIC_COOKIE, 4);
  txid.copy(header, 8);

  const messageWithoutIntegrity = Buffer.concat([header, attributesBuffer]);
  if (!integrityKey) {
    return messageWithoutIntegrity;
  }

  const integrity = crypto.createHmac('sha1', integrityKey).update(messageWithoutIntegrity).digest();
  return Buffer.concat([messageWithoutIntegrity, buildAttribute(ATTR.MESSAGE_INTEGRITY, integrity)]);
};

const parseStunMessage = (buffer: Buffer): ParsedStunMessage | null => {
  if (buffer.length < 20 || buffer.readUInt32BE(4) !== MAGIC_COOKIE) {
    return null;
  }
  const type = buffer.readUInt16BE(0);
  const length = buffer.readUInt16BE(2);
  const txid = Buffer.from(buffer.subarray(8, 20));
  const end = Math.min(buffer.length, 20 + length);
  const attrs = new Map<number, Buffer[]>();
  let offset = 20;
  while (offset + 4 <= end) {
    const attrType = buffer.readUInt16BE(offset);
    const attrLength = buffer.readUInt16BE(offset + 2);
    const valueStart = offset + 4;
    const valueEnd = valueStart + attrLength;
    if (valueEnd > end) {
      break;
    }
    const value = Buffer.from(buffer.subarray(valueStart, valueEnd));
    const existing = attrs.get(attrType) ?? [];
    existing.push(value);
    attrs.set(attrType, existing);
    offset = valueStart + Math.ceil(attrLength / 4) * 4;
  }
  return { type, txid, attrs };
};

const getAttribute = (message: ParsedStunMessage, type: number): Buffer | null => {
  return message.attrs.get(type)?.[0] ?? null;
};

const parseErrorCode = (message: ParsedStunMessage) => {
  const value = getAttribute(message, ATTR.ERROR_CODE);
  if (!value || value.length < 4) {
    return { code: null as number | null, reason: null as string | null };
  }
  const code = value[2] * 100 + value[3];
  const reason = value.subarray(4).toString('utf8').trim() || null;
  return { code, reason };
};

const parseXorAddress = (value: Buffer | null, txid: Buffer): { address: string; port: number } | null => {
  if (!value || value.length < 4) {
    return null;
  }
  const family = value[1];
  const port = value.readUInt16BE(2) ^ (MAGIC_COOKIE >>> 16);
  if (family === 0x01 && value.length >= 8) {
    const encoded = value.readUInt32BE(4) ^ MAGIC_COOKIE;
    const address = [
      (encoded >>> 24) & 0xff,
      (encoded >>> 16) & 0xff,
      (encoded >>> 8) & 0xff,
      encoded & 0xff,
    ].join('.');
    return { address, port };
  }
  if (family === 0x02 && value.length >= 20) {
    const mask = Buffer.alloc(16);
    mask.writeUInt32BE(MAGIC_COOKIE, 0);
    txid.copy(mask, 4);
    const decoded = Buffer.alloc(16);
    for (let index = 0; index < 16; index += 1) {
      decoded[index] = value[4 + index] ^ mask[index];
    }
    const groups: string[] = [];
    for (let index = 0; index < 16; index += 2) {
      groups.push(decoded.readUInt16BE(index).toString(16));
    }
    return { address: groups.join(':'), port };
  }
  return null;
};

const resolveTarget = async (host: string): Promise<{ address: string; family: 4 | 6 } | null> => {
  const literalFamily = net.isIP(host);
  if (literalFamily === 4 || literalFamily === 6) {
    return { address: host, family: literalFamily };
  }
  try {
    const results = await dns.lookup(host, { all: true });
    const chosen = results.find((result) => result.family === 4) ?? results[0];
    if (!chosen) {
      return null;
    }
    return { address: chosen.address, family: chosen.family === 6 ? 6 : 4 };
  } catch (error) {
    console.warn('[TURN][server][probe] DNS lookup failed', { host, error });
    return null;
  }
};

const sendRequest = (
  socket: dgram.Socket,
  address: string,
  port: number,
  request: Buffer,
  txid: Buffer
): Promise<ParsedStunMessage | null> => {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (message: ParsedStunMessage | null) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.off('message', onMessage);
      socket.off('error', onError);
      clearTimeout(timeout);
      resolve(message);
    };
    const onMessage = (message: Buffer) => {
      const parsed = parseStunMessage(message);
      if (!parsed || !parsed.txid.equals(txid)) {
        return;
      }
      finish(parsed);
    };
    const onError = (error: Error) => {
      console.warn('[TURN][server][probe] UDP socket error', { error: error.message });
      finish(null);
    };
    const timeout = setTimeout(() => finish(null), REQUEST_TIMEOUT_MS);
    socket.on('message', onMessage);
    socket.on('error', onError);
    socket.send(request, port, address, (error) => {
      if (error) {
        console.warn('[TURN][server][probe] UDP send failed', { address, port, error: error.message });
        finish(null);
      }
    });
  });
};

const randomTransactionId = () => crypto.randomBytes(12);

const probeTurnUrl = async (url: string, server: IceServerConfig): Promise<void> => {
  const target = parseTurnUrl(url);
  if (!target) {
    console.warn('[TURN][server][probe] Could not parse TURN URL', { url });
    return;
  }
  const resolved = await resolveTarget(target.host);
  if (!resolved) {
    console.warn('[TURN][server][probe] Could not resolve TURN host', { url, host: target.host });
    return;
  }

  const socket = dgram.createSocket(resolved.family === 6 ? 'udp6' : 'udp4');
  const baseLog = {
    url,
    serverAddress: resolved.address,
    serverPort: target.port,
    username: server.username,
  };

  try {
    const requestedTransport = Buffer.from([17, 0, 0, 0]);
    const lifetime = Buffer.alloc(4);
    lifetime.writeUInt32BE(600, 0);
    const unauthenticatedTxid = randomTransactionId();
    const unauthenticatedRequest = buildStunMessage(
      MESSAGE_TYPE.ALLOCATE_REQUEST,
      unauthenticatedTxid,
      [buildAttribute(ATTR.REQUESTED_TRANSPORT, requestedTransport), buildAttribute(ATTR.LIFETIME, lifetime)]
    );

    console.log('[TURN][server][probe] Sending unauthenticated TURN Allocate over UDP', baseLog);
    const challenge = await sendRequest(socket, resolved.address, target.port, unauthenticatedRequest, unauthenticatedTxid);
    if (!challenge) {
      console.error('[TURN][server][probe] No response from TURN server (UDP reachability/firewall problem)', baseLog);
      return;
    }
    if (challenge.type === MESSAGE_TYPE.ALLOCATE_SUCCESS) {
      const relayed = parseXorAddress(getAttribute(challenge, ATTR.XOR_RELAYED_ADDRESS), challenge.txid);
      console.log('[TURN][server][probe] TURN server accepted unauthenticated Allocate', {
        ...baseLog,
        relayedAddress: relayed?.address ?? null,
        relayedPort: relayed?.port ?? null,
      });
      return;
    }

    const { code, reason } = parseErrorCode(challenge);
    const realmBuffer = getAttribute(challenge, ATTR.REALM);
    const nonceBuffer = getAttribute(challenge, ATTR.NONCE);
    const realm = realmBuffer?.toString('utf8') ?? '';
    const nonce = nonceBuffer?.toString('utf8') ?? '';
    console.log('[TURN][server][probe] Received TURN challenge', {
      ...baseLog,
      responseType: `0x${challenge.type.toString(16)}`,
      errorCode: code,
      reason,
      realm,
      nonceLength: nonce.length,
    });
    if (challenge.type !== MESSAGE_TYPE.ALLOCATE_ERROR || !realm || !nonce) {
      console.error('[TURN][server][probe] Unexpected TURN Allocate challenge response', baseLog);
      return;
    }

    const integrityKey = crypto.createHash('md5').update(`${server.username}:${realm}:${server.credential}`).digest();
    const authenticatedTxid = randomTransactionId();
    const authenticatedRequest = buildStunMessage(
      MESSAGE_TYPE.ALLOCATE_REQUEST,
      authenticatedTxid,
      [
        buildAttribute(ATTR.REQUESTED_TRANSPORT, requestedTransport),
        buildAttribute(ATTR.LIFETIME, lifetime),
        buildAttribute(ATTR.USERNAME, Buffer.from(server.username, 'utf8')),
        buildAttribute(ATTR.REALM, Buffer.from(realm, 'utf8')),
        buildAttribute(ATTR.NONCE, Buffer.from(nonce, 'utf8')),
      ],
      integrityKey
    );
    console.log('[TURN][server][probe] Sending authenticated TURN Allocate over UDP', {
      ...baseLog,
      realm,
    });
    const authenticatedResponse = await sendRequest(socket, resolved.address, target.port, authenticatedRequest, authenticatedTxid);
    if (!authenticatedResponse) {
      console.error('[TURN][server][probe] No response to authenticated TURN Allocate (credential or nonce issue)', {
        ...baseLog,
        realm,
      });
      return;
    }
    if (authenticatedResponse.type !== MESSAGE_TYPE.ALLOCATE_SUCCESS) {
      const responseError = parseErrorCode(authenticatedResponse);
      console.error('[TURN][server][probe] TURN Allocate failed (check TURN_USERNAME/TURN_PASSWORD vs turnserver.conf user=...)', {
        ...baseLog,
        realm,
        responseType: `0x${authenticatedResponse.type.toString(16)}`,
        errorCode: responseError.code,
        reason: responseError.reason,
      });
      return;
    }

    const relayed = parseXorAddress(getAttribute(authenticatedResponse, ATTR.XOR_RELAYED_ADDRESS), authenticatedResponse.txid);
    const mapped = parseXorAddress(getAttribute(authenticatedResponse, ATTR.XOR_MAPPED_ADDRESS), authenticatedResponse.txid);
    const responseLifetime = getAttribute(authenticatedResponse, ATTR.LIFETIME)?.readUInt32BE(0) ?? null;
    console.log('[TURN][server][probe] TURN Allocate succeeded', {
      ...baseLog,
      realm,
      relayedAddress: relayed?.address ?? null,
      relayedPort: relayed?.port ?? null,
      mappedAddress: mapped?.address ?? null,
      mappedPort: mapped?.port ?? null,
      lifetimeSeconds: responseLifetime,
    });

    if (relayed && (relayed.address === '127.0.0.1' || relayed.address.startsWith('192.168.') || relayed.address.startsWith('10.') || relayed.address.startsWith('172.'))) {
      console.warn('[TURN][server][probe] TURN server returned a private relayed address; check external-ip=PUBLIC_IP/PRIVATE_IP in turnserver.conf', {
        ...baseLog,
        relayedAddress: relayed.address,
      });
    }

    const refreshTxid = randomTransactionId();
    const zeroLifetime = Buffer.alloc(4);
    const refreshRequest = buildStunMessage(
      MESSAGE_TYPE.REFRESH_REQUEST,
      refreshTxid,
      [
        buildAttribute(ATTR.LIFETIME, zeroLifetime),
        buildAttribute(ATTR.USERNAME, Buffer.from(server.username, 'utf8')),
        buildAttribute(ATTR.REALM, Buffer.from(realm, 'utf8')),
        buildAttribute(ATTR.NONCE, Buffer.from(nonce, 'utf8')),
      ],
      integrityKey
    );
    await sendRequest(socket, resolved.address, target.port, refreshRequest, refreshTxid);
  } catch (error) {
    console.error('[TURN][server][probe] Probe failed with exception', { ...baseLog, error });
  } finally {
    try {
      socket.close();
    } catch {}
  }
};

export async function probeTurnServerConfig(): Promise<void> {
  const iceConfig = getClientIceConfig();
  if (!iceConfig.iceServers?.length) {
    return;
  }
  for (const server of iceConfig.iceServers) {
    for (const url of server.urls) {
      await probeTurnUrl(url, server);
    }
  }
}
