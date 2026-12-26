import type { ExpressionKind } from '../../../server/src/expressions/rules'

// The server's own rules, so that both sides always agree.
export * from '../../../server/src/expressions/rules'

/** A custom emoji, a sticker or a sound of a server. */
export type Expression = {
  id: string
  kind: ExpressionKind
  name: string
  /** A related emoji of stickers and sounds. */
  emoji: string | null
  /** Percent, of sounds only. */
  volume: number
  animated: boolean
  /** The whole address of the file. */
  url: string
  creatorId: string | null
}

export const EXPRESSION_LABELS: Record<ExpressionKind, { one: string; many: string }> = {
  emoji: { one: 'emoji', many: 'emoji' },
  sticker: { one: 'sticker', many: 'stickers' },
  sound: { one: 'sound', many: 'sounds' }
}

const FILE = /^\/expressions\/[\w-]{1,80}\.(?:png|jpg|gif|webp|wav)$/

/** The address of a file, or null if the server names something else. */
export const expressionFileUrl = (path: unknown, base: string): string | null =>
  typeof path === 'string' && FILE.test(path) ? base + path : null

/** What a server sent, or null if it makes no sense. */
export const readExpression = (value: any, base: string): Expression | null => {
  const url = expressionFileUrl(value?.url, base)
  if (!url || typeof value.id !== 'string' || !/^[\w-]{1,64}$/.test(value.id) || !['emoji', 'sticker', 'sound'].includes(value.kind)
    || typeof value.name !== 'string' || !value.name) return null
  return {
    id: value.id,
    kind: value.kind,
    name: value.name.slice(0, 64),
    emoji: typeof value.emoji === 'string' ? value.emoji : null,
    volume: typeof value.volume === 'number' ? Math.min(100, Math.max(0, value.volume)) : 100,
    animated: value.animated === true,
    url,
    creatorId: typeof value.creator_id === 'string' ? value.creator_id : null
  }
}

/** The list after a message about it. The messages can come before the list, which then has the change already. */
export const changeExpressions = (list: readonly Expression[], type: string, payload: any, base: string): Expression[] => {
  if (type === 'expressions_list') {
    return Array.isArray(payload.expressions) ? payload.expressions.flatMap((entry: unknown) => readExpression(entry, base) ?? []) : []
  }
  if (type === 'expression_deleted') return list.filter(({ id }) => id !== payload.id)
  const entry = readExpression(payload.expression, base)
  if (!entry) return [...list]
  return list.some(({ id }) => id === entry.id) ? list.map((old) => old.id === entry.id ? entry : old) : [...list, entry]
}
