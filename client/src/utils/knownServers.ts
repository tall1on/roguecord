const storageKey = 'roguecord.known-servers.v1';

function load(): Record<string, string[]> {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function hostsOf(known: Record<string, string[]>, serverId: string): string[] {
  return Object.hasOwn(known, serverId) && Array.isArray(known[serverId]) ? known[serverId] : [];
}

/**
 * Login proofs are only valid for one server. A hostile server could still show us the id of a
 * server we use and pass our proof on to it, so an id we know must come from an address we know.
 * Returns the known addresses when this one is new for that server, otherwise null.
 */
export function unexpectedAddress(serverId: string, address: string): string[] | null {
  const hosts = hostsOf(load(), serverId);
  return !hosts.length || hosts.includes(new URL(address).host) ? null : hosts;
}

export function rememberServer(serverId: string, address: string) {
  const known = load();
  const hosts = hostsOf(known, serverId);
  const { host } = new URL(address);
  if (hosts.includes(host)) return;
  localStorage.setItem(storageKey, JSON.stringify({ ...known, [serverId]: [...hosts, host] }));
}

export function forgetServerAddress(address: string) {
  const known = load();
  const { host } = new URL(address);
  const left = Object.keys(known)
    .map(id => [id, hostsOf(known, id).filter(entry => entry !== host)] as const)
    .filter(([, hosts]) => hosts.length);
  localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(left)));
}
