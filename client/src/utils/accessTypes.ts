/** Answers of the server about invites, privilege keys and who may join. */
export type JoinMode = 'open' | 'invite' | 'password'

type UseLimits = { expires_at: number | null; max_uses: number | null; uses: number; created_at: number }

export type Invite = UseLimits & {
  id: string
  /** Only for its creator. */
  code: string | null
  code_start: string
  creator_id: string
  creator_name: string | null
  role_ids: string[]
  problem: 'expired' | 'used_up' | 'creator' | null
}

export type PrivilegeKey = UseLimits & {
  id: string
  role_id: string
  creator_id: string
  creator_name: string | null
  note: string | null
  problem: 'expired' | 'used_up' | null
}

const PROBLEMS = { expired: 'Expired', used_up: 'Used up', creator: 'Creator may not invite any more' }
export const getProblemLabel = (problem: keyof typeof PROBLEMS | null) => problem ? PROBLEMS[problem] : ''
export const getUsesLabel = ({ uses, max_uses }: UseLimits) => max_uses === null ? `${uses} ${uses === 1 ? 'use' : 'uses'}` : `${uses} of ${max_uses} uses`

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong'
