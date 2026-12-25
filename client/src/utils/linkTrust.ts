const STORAGE_KEY = 'roguecord:trusted-link-hosts'
const MAX_HOSTS = 200

const readHosts = (): string[] => {
  try {
    const hosts: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(hosts) ? hosts.filter((host): host is string => typeof host === 'string') : []
  } catch {
    return []
  }
}

/** Whether links to this host open without a question, although their text says something else. */
export const isTrustedLinkHost = (host: string) => readHosts().includes(host)

export const trustLinkHost = (host: string) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...readHosts().filter((entry) => entry !== host), host].slice(-MAX_HOSTS)))
  } catch {
    // Then it asks again.
  }
}
