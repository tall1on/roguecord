/** Address and code in one, for the window that adds servers. */
export const createInviteLink = (address: string, code: string) => `${address.replace(/\/+$/, '')}/invite/${code}`

const cleanCode = (code: string) => code.replace(/[\s-]/g, '').toUpperCase()

/** What somebody pasted: an address, or a link with a code. The address still has to be normalized. */
export const parseServerInput = (input: string): { address: string; code: string | null } => {
  const text = input.trim().replace(/^http(s?):\/\//i, 'ws$1://')
  const match = /^(.+?)\/invite\/([a-z0-9-]+)\/*$/i.exec(text)
  return { address: match?.[1] ?? text, code: match ? cleanCode(match[2]!) : null }
}

/** The code from a whole link or typed by hand. */
export const parseInviteCode = (input: string) => parseServerInput(input).code ?? cleanCode(input)
