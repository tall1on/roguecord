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

const DEFAULT_TURN_PORT = 3478;
const DEFAULT_TURN_USERNAME = 'roguecord';
const DEFAULT_TURN_PASSWORD = 'change-me';
const TURN_DISABLED_VALUES = new Set(['off', 'none', 'disabled', 'false']);

const isLoopbackOrWildcardHost = (host: string): boolean => {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized === '0.0.0.0'
    || normalized === '::'
    || normalized === '::1'
    || normalized.startsWith('127.');
};

const buildDefaultTurnUrl = (env: NodeJS.ProcessEnv): string => {
  const announcedAddress = env.MEDIASOUP_ANNOUNCED_IP?.trim();
  if (!announcedAddress || isLoopbackOrWildcardHost(announcedAddress)) {
    return '';
  }
  const host = announcedAddress.includes(':') && !announcedAddress.startsWith('[')
    ? `[${announcedAddress}]`
    : announcedAddress;
  return `turn:${host}:${DEFAULT_TURN_PORT}?transport=udp`;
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
  const rawUrlsSetting = env.TURN_URLS?.trim();
  if (rawUrlsSetting && TURN_DISABLED_VALUES.has(rawUrlsSetting.toLowerCase())) {
    console.info('[TURN][server] TURN disabled by TURN_URLS', { value: rawUrlsSetting });
    return {};
  }

  const defaultUrl = rawUrlsSetting ? '' : buildDefaultTurnUrl(env);
  const rawUrls = rawUrlsSetting || defaultUrl;
  if (!rawUrls) {
    console.info('[TURN][server] TURN disabled (no TURN_URLS and no public MEDIASOUP_ANNOUNCED_IP)', {
      TURN_URLS: rawUrlsSetting || null,
      MEDIASOUP_ANNOUNCED_IP: env.MEDIASOUP_ANNOUNCED_IP?.trim() || null
    });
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

  const configuredUsername = env.TURN_USERNAME?.trim();
  const configuredCredential = env.TURN_PASSWORD?.trim();
  if (Boolean(configuredUsername) !== Boolean(configuredCredential)) {
    console.warn('[TURN] TURN_USERNAME and TURN_PASSWORD must be set together; TURN relay is disabled.');
    return {};
  }
  const username = configuredUsername || DEFAULT_TURN_USERNAME;
  const credential = configuredCredential || DEFAULT_TURN_PASSWORD;

  // Coturn may not exist when nobody configured it, so only an explicit TURN_URLS can require it.
  const defaultPolicy: IceTransportPolicy = rawUrlsSetting ? 'relay' : 'all';
  const rawPolicy = env.TURN_ICE_TRANSPORT_POLICY?.trim().toLowerCase() || defaultPolicy;
  let iceTransportPolicy: IceTransportPolicy = defaultPolicy;
  if (rawPolicy === 'all' || rawPolicy === 'relay') {
    iceTransportPolicy = rawPolicy;
  } else {
    console.warn(`[TURN] Invalid TURN_ICE_TRANSPORT_POLICY "${env.TURN_ICE_TRANSPORT_POLICY}"; using "${defaultPolicy}".`);
  }

  console.info('[TURN][server] Resolved ICE config', {
    source: rawUrlsSetting ? 'TURN_URLS' : 'default-from-MEDIASOUP_ANNOUNCED_IP',
    urls,
    username,
    credentialPresent: Boolean(credential),
    credentialLength: credential.length,
    iceTransportPolicy
  });

  return {
    iceServers: [{ urls, username, credential }],
    iceTransportPolicy
  };
}
