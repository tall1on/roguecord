/** The same 60 digits on both sides, if both see the right identity keys. */
export async function safetyNumber(a: string, b: string): Promise<string[]> {
  const text = `roguecord:safety:v1:${[a, b].sort().join(':')}`
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-512', new TextEncoder().encode(text)))
  return Array.from({ length: 12 }, (_, group) => {
    const value = bytes.subarray(group * 5, group * 5 + 5).reduce((sum, byte) => sum * 256 + byte, 0)
    return String(value % 100_000).padStart(5, '0')
  })
}
