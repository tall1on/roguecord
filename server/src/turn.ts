export type IceTransportPolicy = 'all' | 'relay';

export type IceServerConfig = {
  urls: string[];
  username: string;
  credential: string;
};

export type ClientIceConfig = {
  iceServers?: IceServerConfig[];
  iceTransportPolicy?: IceTransportPolicy;
};

const normalizeUdpTurnUrl = (rawUrl: string): string | null => {
  const value = rawUrl.trim();
  if (!value || /^turns:/i.test(value) || !/^turn:/i.test(value)) {
    return null;
  }

  const withoutScheme = value.slice('turn:'.length);
  const queryIndex = withoutScheme.indexOf('?');
  const base = queryIndex === -1 ? withoutScheme : withoutScheme.slice(0, queryIndex);
  if (!base.trim()) {
    return null;
  }

  const rawQuery = queryIndex === -1 ? '' : withoutScheme.slice(queryIndex + 1);
  const params = new URLSearchParams(rawQuery);
  for (const transport of params.getAll('transport')) {
    if (transport.trim().toLowerCase() !== 'udp') {
      return null;
    }
  }

  params.delete('transport');
  params.append('transport', 'udp');
  return `turn:${base}?${params.toString()}`;
};

const normalizeUdpTurnUrls = (rawUrls: string) => {
  const entries = rawUrls.split(',').map((entry) => entry.trim()).filter(Boolean);
  const normalized = entries.map(normalizeUdpTurnUrl);
  return {
    urls: [...new Set(normalized.filter((entry): entry is string => entry !== null))],
    rejectedCount: normalized.filter((entry) => entry === null).length
  };
};

export function parseUdpTurnUrls(rawUrls: string | undefined): string[] {
  return rawUrls ? normalizeUdpTurnUrls(rawUrls).urls : [];
}

export function getClientIceConfig(env: NodeJS.ProcessEnv = process.env): ClientIceConfig {
  const rawUrls = env.TURN_URLS?.trim();
  if (!rawUrls) {
    return {};
  }

  const { urls, rejectedCount } = normalizeUdpTurnUrls(rawUrls);
  if (rejectedCount > 0) {
    console.warn(`[TURN] Ignoring ${rejectedCount} invalid TURN URL entr${rejectedCount === 1 ? 'y' : 'ies'}: only UDP turn: URLs are supported (no TCP/TLS fallback).`);
  }
  if (urls.length === 0) {
    console.warn('[TURN] TURN_URLS contains no valid UDP turn: URLs; TURN relay is disabled.');
    return {};
  }

  const username = env.TURN_USERNAME?.trim();
  const credential = env.TURN_PASSWORD?.trim();
  if (!username || !credential) {
    console.warn('[TURN] TURN_URLS is set but TURN_USERNAME or TURN_PASSWORD is missing; TURN relay is disabled.');
    return {};
  }

  const rawPolicy = (env.TURN_ICE_TRANSPORT_POLICY || 'relay').trim().toLowerCase();
  let iceTransportPolicy: IceTransportPolicy = 'relay';
  if (rawPolicy === 'all' || rawPolicy === 'relay') {
    iceTransportPolicy = rawPolicy;
  } else {
    console.warn(`[TURN] Invalid TURN_ICE_TRANSPORT_POLICY "${env.TURN_ICE_TRANSPORT_POLICY}"; using "relay".`);
  }

  return {
    iceServers: [{ urls, username, credential }],
    iceTransportPolicy
  };
}
