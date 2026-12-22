import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';

const plain = (address = '') => address.trim().replace(/^::ffff:(?=\d+\.)/i, '');

function trustedProxies() {
  const list = new BlockList();
  for (const entry of (process.env.TRUSTED_PROXIES ?? '').split(',').map(item => item.trim()).filter(Boolean)) {
    const [address = '', bits] = entry.split('/');
    const version = isIP(address);
    const prefix = bits === undefined ? (version === 6 ? 128 : 32) : Number(bits);
    try {
      if (!version) throw new Error('not an IP address');
      list.addSubnet(address, prefix, version === 6 ? 'ipv6' : 'ipv4');
    } catch {
      console.warn(`[WS] Ignoring invalid TRUSTED_PROXIES entry: ${entry}`);
    }
  }
  return list;
}

let trusted: BlockList | undefined;

/**
 * The address IP bans apply to. Behind a reverse proxy every connection comes from the proxy, so it
 * is taken from the entry the proxy added (the last one: anything before it can be made up by the
 * client). Only proxies listed in TRUSTED_PROXIES are believed.
 */
export function clientAddress(req: Pick<IncomingMessage, 'headers' | 'socket'>, proxies = trusted ??= trustedProxies()): string | undefined {
  const peer = plain(req.socket.remoteAddress);
  const version = isIP(peer);
  if (!version || !proxies.check(peer, version === 6 ? 'ipv6' : 'ipv4')) return peer || undefined;
  const forwarded = plain(String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1));
  return isIP(forwarded) ? forwarded : peer;
}
