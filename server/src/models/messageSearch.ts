import type { MessagePageCursor, MessageRow } from './messages';
import { dbAll } from './store';

export type MessageContentKind = 'file' | 'image' | 'link';

export type MessageSearch = {
  text: string;
  /** Only these channels are searched. */
  channelIds: string[];
  authorId?: string;
  has: MessageContentKind[];
  /** From this time on, as `YYYY-MM-DD HH:MM:SS` in UTC. */
  after?: string;
  /** Before this time. */
  before?: string;
  /** `next` of the previous page. */
  cursor?: string;
};

const MAX_TERMS = 16;

/**
 * Words match their beginning and text in quotes matches exactly. Every term becomes an FTS5 string, in which nothing has
 * a special meaning. Returns null if there is nothing to search for, because only letters and digits are indexed.
 */
export const toFullTextQuery = (text: string): string | null => {
  const terms: string[] = [];
  for (const [part, phrase] of text.replaceAll('\0', ' ').matchAll(/"([^"]*)"|[^\s"]+/g)) {
    const term = phrase ?? part;
    if (!/[\p{L}\p{N}]/u.test(term)) continue;
    // Every word starting with one letter would be nearly everything.
    terms.push(phrase === undefined && [...term].length > 1 ? `"${term}"*` : `"${term}"`);
  }
  return terms.length ? terms.slice(0, MAX_TERMS).join(' ') : null;
};

const IMAGE_EXTENSIONS = ['apng', 'avif', 'bmp', 'gif', 'ico', 'jfif', 'jpeg', 'jpg', 'png', 'webp'];
const CONTENT_FILTERS: Record<MessageContentKind, string> = {
  file: 'EXISTS (SELECT 1 FROM message_attachments a WHERE a.message_id = m.id)',
  image: `EXISTS (SELECT 1 FROM message_attachments a WHERE a.message_id = m.id AND (a.mime_type LIKE 'image/%'
    OR ${IMAGE_EXTENSIONS.map((extension) => `a.original_name LIKE '%.${extension}'`).join(' OR ')}))`,
  link: "(m.content LIKE '%http://%' OR m.content LIKE '%https://%')"
};
export const isMessageContentKind = (value: unknown): value is MessageContentKind =>
  typeof value === 'string' && Object.hasOwn(CONTENT_FILTERS, value);

/** The newest matches first. `next` continues after them; it is null when there are no more. */
export const searchMessages = async (search: MessageSearch, limit: number): Promise<{ rows: MessageRow[]; next: string | null }> => {
  const query = toFullTextQuery(search.text);
  if (!search.channelIds.length || (search.text.trim() && !query)) return { rows: [], next: null };

  const where: string[] = [];
  const params: Array<string | number> = [];
  const add = (condition: string, ...values: Array<string | number>) => { where.push(condition); params.push(...values); };

  let from: string, order: string;
  if (query) {
    // The entries are numbered in the order of time, and the index can be read backwards without sorting.
    from = 'message_search CROSS JOIN message_search_entries e ON e.id = message_search.rowid CROSS JOIN messages m ON m.id = e.message_id';
    order = 'message_search.rowid DESC';
    add('message_search MATCH ?', query);
    const position = Number(search.cursor);
    if (search.cursor && Number.isSafeInteger(position)) add('message_search.rowid < ?', position);
  } else {
    from = 'messages m';
    order = 'm.created_at DESC, m.rowid DESC';
    const cursor = parseTimeCursor(search.cursor);
    if (cursor) {
      add('m.created_at <= ? AND (m.created_at < ? OR m.rowid < COALESCE((SELECT rowid FROM messages WHERE id = ?), 9223372036854775807))',
        cursor.createdAt, cursor.createdAt, cursor.id);
    }
  }
  // The plus keeps SQLite from reading whole channels to sort them. With one channel, its index has the right order.
  if (search.channelIds.length === 1) add(`${query ? '+' : ''}m.channel_id = ?`, search.channelIds[0]!);
  else add('+m.channel_id IN (SELECT value FROM json_each(?))', JSON.stringify(search.channelIds));
  if (search.authorId) add('m.user_id = ?', search.authorId);
  if (search.after) add('m.created_at >= ?', search.after);
  if (search.before) add('m.created_at < ?', search.before);
  for (const kind of new Set(search.has)) add(CONTENT_FILTERS[kind]);

  const found = await dbAll<MessageRow & { search_position?: number }>(
    `SELECT m.*${query ? ', e.id AS search_position' : ''} FROM ${from} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`,
    [...params, limit + 1]);
  const rows = found.slice(0, limit).map(({ search_position, ...row }) => ({ row, search_position }));
  const last = rows.at(-1);
  return {
    rows: rows.map(({ row }) => row),
    next: found.length > limit && last ? (query ? String(last.search_position) : `${last.row.created_at}|${last.row.id}`) : null
  };
};

const parseTimeCursor = (cursor: string | undefined): MessagePageCursor | null => {
  const at = cursor?.indexOf('|') ?? -1;
  return cursor && at > 0 ? { createdAt: cursor.slice(0, at), id: cursor.slice(at + 1) } : null;
};
