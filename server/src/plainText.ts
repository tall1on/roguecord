import type { TextNode, TimeFormat } from './messageText';

export type NamedMention = { name: string; color: string | null };

/** The current names of what texts mention. Whatever is missing is gone, or not for this member to know. */
export type MentionNames = {
  users: Map<string, NamedMention>;
  roles: Map<string, NamedMention>;
  channels: Map<string, string>;
  /** Custom emoji that exist, with where their pictures are. */
  emojis?: Map<string, { name: string; url: string }>;
};

/** How a mention looks as plain text, such as `@Anna`. */
export const mentionLabel = (node: Extract<TextNode, { type: 'user' | 'role' | 'channel' }>, names: MentionNames): string => {
  if (node.type === 'channel') return `#${names.channels.get(node.id) ?? 'unknown channel'}`;
  if (node.type === 'role') return `@${names.roles.get(node.id)?.name ?? 'deleted-role'}`;
  return `@${names.users.get(node.id)?.name ?? 'unknown-user'}`;
};

/** A custom emoji as plain text. Without its picture, it keeps the name it had. */
export const emojiLabel = ({ id, name }: Extract<TextNode, { type: 'emoji' }>, names: MentionNames): string => `:${names.emojis?.get(id)?.name ?? name}:`;

const endLine = (text: string) => text && !text.endsWith('\n') ? `${text}\n` : text;

type TimeLabel = (at: number, format: TimeFormat) => string;
/** The server does not know the time zone of the reader. */
const utcLabel: TimeLabel = (at) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const toPlain = (nodes: readonly TextNode[], names: MentionNames, hideSpoilers: boolean, timeLabel: TimeLabel, indent = ''): string => {
  let text = '';
  let afterBlock = false;
  for (const node of nodes) {
    const isBlock = node.type === 'heading' || node.type === 'quote' || node.type === 'list' || node.type === 'codeblock';
    if (isBlock || afterBlock) text = endLine(text);
    afterBlock = isBlock;
    const inner = (children: readonly TextNode[]) => toPlain(children, names, hideSpoilers, timeLabel, indent);
    switch (node.type) {
      case 'text': case 'code': case 'codeblock': text += node.text; break;
      case 'link': text += node.label ? inner(node.label) : node.url; break;
      case 'user': case 'role': case 'channel': text += mentionLabel(node, names); break;
      case 'time': text += timeLabel(node.at, node.format); break;
      case 'everyone': text += `@${node.name}`; break;
      case 'emoji': text += emojiLabel(node, names); break;
      case 'spoiler': text += hideSpoilers ? '(spoiler)' : inner(node.children); break;
      case 'list':
        text += node.items.map((item, index) =>
          `${indent}${node.ordered ? `${node.start + index}.` : '•'} ${toPlain(item, names, hideSpoilers, timeLabel, `${indent}  `)}`).join('\n');
        break;
      default: text += inner(node.children);
    }
  }
  return text;
};

/**
 * Text without markup and with names instead of ids. Previews and notifications hide spoilers and need a single line;
 * copied text keeps its lines.
 */
export const plainTextOf = (nodes: readonly TextNode[], names: MentionNames, { preview = false, timeLabel = utcLabel }: { preview?: boolean; timeLabel?: TimeLabel } = {}): string => {
  const text = toPlain(nodes, names, preview, timeLabel).trim();
  return preview ? text.replace(/\s+/g, ' ') : text;
};
