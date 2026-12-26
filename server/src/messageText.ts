/**
 * The markup of messages. This file has no imports on purpose: the client shows messages with it, and the server finds
 * mentions and links with it, so both always agree on what is code, what is escaped and what is a mention.
 *
 * Anybody can write anything into a message. Parsing takes linear time, and nesting is limited: each kind of
 * formatting can only be open once.
 */

export const MAX_MESSAGE_LENGTH = 4000;
const MAX_URL_LENGTH = 2048;
const MAX_LIST_DEPTH = 5;

export type TextStyle = 'bold' | 'italic' | 'underline' | 'strike' | 'spoiler';

/** Like in Discord: time, with seconds, date, long date, both, with the weekday, and relative to now. */
export type TimeFormat = 't' | 'T' | 'd' | 'D' | 'f' | 'F' | 'R';

export type TextNode =
  | { type: 'text'; text: string }
  | { type: TextStyle; children: TextNode[] }
  | { type: 'code'; text: string }
  | { type: 'codeblock'; text: string; language: string }
  /** A checked http(s) address. `label` is null when the address itself is shown. */
  | { type: 'link'; url: string; label: TextNode[] | null; preview: boolean }
  | { type: 'user' | 'role' | 'channel'; id: string }
  | { type: 'everyone'; name: 'everyone' | 'here' }
  /** A custom emoji of a server. The name is the one it had when the message was written. */
  | { type: 'emoji'; id: string; name: string; animated: boolean }
  /** A moment in milliseconds, for every reader in their own time zone. */
  | { type: 'time'; at: number; format: TimeFormat }
  | { type: 'heading'; level: number; children: TextNode[] }
  | { type: 'quote'; children: TextNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: TextNode[][] };

type Style = '**' | '*' | '__' | '_' | '~~' | '||';
const STYLES: Record<Style, TextStyle> = { '**': 'bold', '*': 'italic', '__': 'underline', '_': 'italic', '~~': 'strike', '||': 'spoiler' };

/** Formatting that was opened, with what followed so far. The outermost frame is not formatting. */
type Frame = { mark: Style | '[' | ''; nodes: TextNode[]; special: number };

const HEADING = /(#{1,3}) +(?=\S)/y;
const LIST_ITEM = /( *)(?:[-*]|(\d{1,9})\.) +(?=\S)/y;
const SCHEME = /https?:\/\//iy;
const HIDDEN_PREVIEW = /<(https?:\/\/[^\s<>]+)>/iy;
const MENTION = /<(@[&!]?|#)([\w-]{1,64})>/y;
const EMOJI = /<(a?):(\w{2,32}):([\w-]{1,64})>/y;
const TIME = /<t:(-?\d{1,13})(?::([tTdDfFR]))?>/y;
const MAX_TIME_MS = 8.64e15;
const EVERYONE = /@(everyone|here)(?![\p{L}\p{N}_])/uy;
const LANGUAGE = /^([\w+\-.#]{1,20})\n/;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const SHRUG = '¯\\_(ツ)_/¯';

const matchAt = (pattern: RegExp, text: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

const isWebAddress = (value: string): boolean => {
  if (value.length > MAX_URL_LENGTH) return false;
  try {
    const { protocol, hostname } = new URL(value);
    return (protocol === 'http:' || protocol === 'https:') && hostname !== '';
  } catch {
    return false;
  }
};

const addText = (nodes: TextNode[], text: string) => {
  if (!text) return;
  const last = nodes[nodes.length - 1];
  if (last?.type === 'text') last.text += text;
  else nodes.push({ type: 'text', text });
};

const addNode = (nodes: TextNode[], node: TextNode) => {
  if (node.type === 'text') addText(nodes, node.text);
  else nodes.push(node);
};

/** Splits what is between two ``` into the language and the code, without empty lines around it. */
const readCodeBlock = (body: string): { language: string; text: string } => {
  const language = LANGUAGE.exec(body)?.[1] ?? '';
  let start = language ? language.length + 1 : 0;
  let end = body.length;
  while (body[start] === '\n') start++;
  while (end > start && body[end - 1] === '\n') end--;
  return { language: language.toLowerCase(), text: body.slice(start, end) };
};

const isQuoteLine = (text: string, at: number) => text.startsWith('> ', at);

const startsBlock = (text: string, at: number, inQuote: boolean): boolean => {
  const char = text[at];
  if (char === '>') return !inQuote && (isQuoteLine(text, at) || text.startsWith('>>> ', at));
  if (char === '#') return matchAt(HEADING, text, at) !== null;
  return char !== undefined && /[ \-*\d]/.test(char) && matchAt(LIST_ITEM, text, at) !== null;
};

/**
 * Reads formatting inside of paragraphs, headings and list items. What it finds out about missing ends is kept
 * for the whole text, so that nothing is searched for again and again.
 */
const createInlineReader = (text: string, inQuote: boolean) => {
  let noMoreFences = false;
  /** Up to where no code with one or two ` ends. */
  const noTicksBefore = [0, 0, 0];
  let noTargetBefore = 0;

  /** The end of code on the same line that started with this many `. */
  const findTicks = (from: number, count: 1 | 2): number => {
    if (from <= noTicksBefore[count]!) return -1;
    let at = from;
    while (at < text.length && text[at] !== '\n') {
      let run = 0;
      while (text[at + run] === '`') run++;
      if (run === count) return at;
      at += run || 1;
    }
    noTicksBefore[count] = at;
    return -1;
  };

  /** Reads `https://…)` or `<https://…>)`, the second half of a link with its own text. */
  const readTarget = (from: number): { url: string; preview: boolean; end: number } | null => {
    const hidden = text[from] === '<';
    const start = hidden ? from + 1 : from;
    if (from < noTargetBefore || !matchAt(SCHEME, text, start)) return null;
    let depth = 0;
    let at = start;
    for (; at < text.length; at++) {
      const char = text[at]!;
      if (isSpace(char) || char === '<') break;
      if (hidden) {
        if (char === '>') break;
      } else if (char === '(') depth++;
      else if (char === ')' && depth-- === 0) break;
    }
    const end = hidden ? at + 1 : at;
    if ((hidden && text[at] !== '>') || text[end] !== ')') {
      noTargetBefore = at;
      return null;
    }
    const url = text.slice(start, at);
    return isWebAddress(url) ? { url, preview: !hidden, end: end + 1 } : null;
  };

  /**
   * Reads from `start` to the end of the line, or in a paragraph to the next block.
   * Returns where it stopped: at the line break of a line, but after the one in front of a block.
   */
  return (start: number, singleLine: boolean): { nodes: TextNode[]; end: number } => {
    const frames: Frame[] = [{ mark: '', nodes: [], special: 0 }];
    /** Counts what cannot be part of the text of a link. */
    let special = 0;
    let pos = start;
    let textStart = start;

    const nodes = () => frames[frames.length - 1]!.nodes;
    const flush = () => { addText(nodes(), text.slice(textStart, pos)); };
    /** Adds the text so far and then this node, and goes on at `next`. */
    const add = (node: TextNode, next: number) => {
      flush();
      nodes().push(node);
      pos = textStart = next;
    };
    const frameOf = (mark: Frame['mark']) => frames.findIndex((frame) => frame.mark === mark);
    const isOpen = (mark: Frame['mark']) => frameOf(mark) > 0;

    /** Turns formatting that has no end back into text. */
    const dissolve = (from: number) => {
      while (frames.length > from) {
        const { mark, nodes: inner } = frames.pop()!;
        addText(nodes(), mark);
        for (const node of inner) addNode(nodes(), node);
      }
    };
    const open = (mark: Frame['mark']) => {
      const index = frameOf(mark);
      if (index > 0) dissolve(index);
      frames.push({ mark, nodes: [], special });
    };
    const close = (mark: Style) => {
      let index = frameOf(mark);
      const next = frames[index + 1];
      // Both parts of *** started at the same place, so either can end first.
      if (next && !frames[index]!.nodes.length && index === frames.length - 2 && STYLES[mark] !== 'spoiler' && next.mark[0] === mark[0]) {
        frames[index]!.mark = next.mark;
        next.mark = mark;
        index++;
      }
      dissolve(index + 1);
      const { nodes: children } = frames.pop()!;
      if (mark === '||') special++;
      if (children.length) nodes().push({ type: STYLES[mark], children });
      else addText(nodes(), mark + mark);
    };

    /** Opens or closes formatting with a run of the same character. */
    const readMarks = (char: string) => {
      let length = 1;
      while (text[pos + length] === char) length++;
      const before = text[pos - 1];
      const after = text[pos + length];
      flush();
      const apply = (mark: Style) => {
        const single = mark.length === 1;
        const inWord = mark === '_';
        if (isOpen(mark) && !(single && isSpace(before)) && !(inWord && isWord(after))) close(mark);
        else if (after !== undefined && !(single && isSpace(after)) && !(inWord && isWord(before))) open(mark);
        else addText(nodes(), mark);
      };
      const one = char as Style;
      const two = (char + char) as Style;
      const hasSingle = char === '*' || char === '_';
      if (length === 2) apply(two);
      else if (length === 1 && hasSingle) apply(one);
      else if (length === 3 && hasSingle) {
        const doubleFirst = frameOf(two) > frameOf(one);
        apply(doubleFirst ? two : one);
        apply(doubleFirst ? one : two);
      } else if (length === 4 && isOpen(two)) {
        close(two);
        open(two);
      } else addText(nodes(), text.slice(pos, pos + length));
      pos = textStart = pos + length;
    };

    const readTicks = () => {
      let count = 1;
      while (text[pos + count] === '`') count++;
      if (count >= 3) {
        const end = noMoreFences ? -1 : text.indexOf('```', pos + 3);
        if (end < 0) noMoreFences = true;
        else {
          const block = readCodeBlock(text.slice(pos + 3, end));
          if (block.text.trim()) {
            special++;
            add({ type: 'codeblock', ...block }, end + 3);
            return;
          }
        }
      } else {
        const end = findTicks(pos + count, count as 1 | 2);
        if (end > 0) {
          let code = text.slice(pos + count, end);
          // A space separates ` in the code from those around it.
          if (code.startsWith(' `')) code = code.slice(1);
          if (code.endsWith('` ')) code = code.slice(0, -1);
          add({ type: 'code', text: code }, end + count);
          return;
        }
      }
      pos += count;
    };

    const readAddress = () => {
      let end = pos;
      let parentheses = 0;
      for (; end < text.length; end++) {
        const char = text[end]!;
        if (isSpace(char) || char === '<' || char === '>' || char === '`' || (char === ']' && isOpen('['))) break;
        if ((char === '|' || char === '*' || char === '~') && text[end + 1] === char && isOpen((char + char) as Style)) break;
        if (char === '(') parentheses++;
        else if (char === ')') parentheses--;
      }
      for (; end > pos; end--) {
        const char = text[end - 1]!;
        if (char === ')' && parentheses < 0) parentheses++;
        else if (char === '_' && text[end - 2] === '_' && isOpen('__')) end--;
        else if (!(',.;:!?]\'"'.includes(char) || ((char === '*' || char === '_') && isOpen(char)))) break;
      }
      const url = text.slice(pos, end);
      if (isWebAddress(url)) {
        special++;
        add({ type: 'link', url, label: null, preview: !isOpen('||') }, end);
      } else pos = Math.max(end, pos + 1);
    };

    const readLinkEnd = () => {
      const index = frameOf('[');
      if (index < 1) {
        pos++;
        return;
      }
      flush();
      textStart = pos;
      const target = text[pos + 1] === '(' ? readTarget(pos + 2) : null;
      dissolve(index + 1);
      const frame = frames[index]!;
      // The text of a link must not look like another address, nor contain something else to click on.
      if (target && frame.nodes.length && frame.special === special) {
        frames.pop();
        special++;
        nodes().push({ type: 'link', url: target.url, label: frame.nodes, preview: target.preview && !isOpen('||') });
        pos = textStart = target.end;
      } else {
        dissolve(index);
        pos++;
      }
    };

    const readAngle = () => {
      const address = matchAt(HIDDEN_PREVIEW, text, pos);
      if (address && isWebAddress(address[1]!)) {
        special++;
        add({ type: 'link', url: address[1]!, label: null, preview: false }, pos + address[0].length);
        return;
      }
      const emoji = matchAt(EMOJI, text, pos);
      if (emoji) {
        add({ type: 'emoji', id: emoji[3]!, name: emoji[2]!, animated: emoji[1] === 'a' }, pos + emoji[0].length);
        return;
      }
      const time = matchAt(TIME, text, pos);
      if (time && Math.abs(Number(time[1]) * 1000) <= MAX_TIME_MS) {
        add({ type: 'time', at: Number(time[1]) * 1000, format: (time[2] ?? 'f') as TimeFormat }, pos + time[0].length);
        return;
      }
      const mention = matchAt(MENTION, text, pos);
      if (!mention) {
        pos++;
        return;
      }
      special++;
      add({ type: mention[1] === '#' ? 'channel' : mention[1] === '@&' ? 'role' : 'user', id: mention[2]! }, pos + mention[0].length);
    };

    /** Whether the reader has to stop after the line break at `pos`. */
    const endsAtLineBreak = () => !singleLine && startsBlock(text, pos + 1, inQuote);

    while (pos < text.length) {
      const char = text[pos]!;
      if (char === '\n') {
        if (singleLine) break;
        const ends = endsAtLineBreak();
        pos++;
        if (ends) break;
      } else if (char === '\\') {
        const next = text[pos + 1];
        if (next !== undefined && PUNCTUATION.test(next)) {
          flush();
          textStart = pos + 1;
          pos += 2;
        } else pos++;
      } else if (char === '`') {
        readTicks();
        const last = nodes()[nodes().length - 1];
        // A code block is on lines of its own, so the line break after it is not shown.
        if (last?.type === 'codeblock' && textStart === pos && text[pos] === '\n' && !singleLine) {
          const ends = endsAtLineBreak();
          pos = textStart = pos + 1;
          if (ends) break;
        }
      } else if (char === '*' || char === '_' || char === '~' || char === '|') readMarks(char);
      else if (char === '<') readAngle();
      else if (char === '[') {
        flush();
        open('[');
        pos = textStart = pos + 1;
      } else if (char === ']') readLinkEnd();
      else if ((char === 'h' || char === 'H') && matchAt(SCHEME, text, pos)) readAddress();
      else if (char === '@' && !isWord(text[pos - 1])) {
        const everyone = matchAt(EVERYONE, text, pos);
        if (everyone) {
          special++;
          add({ type: 'everyone', name: everyone[1] as 'everyone' | 'here' }, pos + everyone[0].length);
        } else pos++;
      } else pos += text.startsWith(SHRUG, pos) ? SHRUG.length : 1;
    }
    flush();
    dissolve(1);
    return { nodes: frames[0]!.nodes, end: pos };
  };
};

const parseBlocks = (text: string, inQuote: boolean): TextNode[] => {
  const readInline = createInlineReader(text, inQuote);
  const nodes: TextNode[] = [];
  let pos = 0;

  const readQuote = (): TextNode => {
    if (text.startsWith('>>> ', pos)) {
      const inner = text.slice(pos + 4);
      pos = text.length;
      return { type: 'quote', children: parseBlocks(inner, true) };
    }
    const lines: string[] = [];
    // An empty line of a quote often has lost its space.
    while (isQuoteLine(text, pos) || (text[pos] === '>' && (text[pos + 1] === '\n' || pos + 1 === text.length))) {
      const lineEnd = text.indexOf('\n', pos);
      const end = lineEnd < 0 ? text.length : lineEnd;
      lines.push(text.slice(pos + 2, end));
      pos = end + 1;
    }
    return { type: 'quote', children: parseBlocks(lines.join('\n'), true) };
  };

  const readList = () => {
    type List = Extract<TextNode, { type: 'list' }>;
    const open: { indent: number; list: List }[] = [];
    for (let item = matchAt(LIST_ITEM, text, pos); item; item = matchAt(LIST_ITEM, text, pos)) {
      const indent = item[1]!.length;
      const ordered = item[2] !== undefined;
      const { nodes: content, end } = readInline(pos + item[0].length, true);
      pos = end + 1;
      while (open.length > 1 && indent < open[open.length - 1]!.indent) open.pop();
      const current = open[open.length - 1];
      const nested = !!current && indent >= current.indent + 2 && open.length < MAX_LIST_DEPTH;
      if (!current || nested || current.list.ordered !== ordered) {
        const list: List = { type: 'list', ordered, start: Number(item[2] ?? 1), items: [] };
        if (!nested) open.pop();
        const parent = open[open.length - 1]?.list.items;
        (parent ? parent[parent.length - 1]! : nodes).push(list);
        open.push({ indent, list });
      }
      open[open.length - 1]!.list.items.push(content);
    }
  };

  while (pos < text.length) {
    if (!startsBlock(text, pos, inQuote)) {
      const { nodes: paragraph, end } = readInline(pos, false);
      for (const node of paragraph) addNode(nodes, node);
      pos = end;
    } else if (text[pos] === '>') nodes.push(readQuote());
    else if (text[pos] === '#') {
      const heading = matchAt(HEADING, text, pos)!;
      const { nodes: children, end } = readInline(pos + heading[0].length, true);
      nodes.push({ type: 'heading', level: heading[1]!.length, children });
      pos = end + 1;
    } else readList();
  }
  return nodes;
};

export const parseMessageText = (content: string): TextNode[] => parseBlocks(content.replace(/\r\n?/g, '\n'), false);

/** Text that shows up exactly as it is, without formatting, links or mentions. */
export const escapeMessageText = (text: string): string => text.replace(/[\\*_~|<>[\]@:`#-]/g, '\\$&');

/** Calls `visit` for every node, from the outside to the inside. */
export const visitTextNodes = (nodes: readonly TextNode[], visit: (node: TextNode) => void): void => {
  for (const node of nodes) {
    visit(node);
    if (node.type === 'list') for (const item of node.items) visitTextNodes(item, visit);
    else if (node.type === 'link') visitTextNodes(node.label ?? [], visit);
    else if ('children' in node) visitTextNodes(node.children, visit);
  }
};

export type MentionedIds = { users: Set<string>; roles: Set<string>; channels: Set<string>; everyone: boolean; here: boolean };

/** What a text would mention, whether or not its author may do that. */
export const findMentions = (nodes: readonly TextNode[]): MentionedIds => {
  const found: MentionedIds = { users: new Set(), roles: new Set(), channels: new Set(), everyone: false, here: false };
  visitTextNodes(nodes, (node) => {
    if (node.type === 'user') found.users.add(node.id);
    else if (node.type === 'role') found.roles.add(node.id);
    else if (node.type === 'channel') found.channels.add(node.id);
    else if (node.type === 'everyone') found[node.name] = true;
  });
  return found;
};

/** The addresses that get a preview, in their order. */
export const findPreviewLinks = (nodes: readonly TextNode[]): string[] => {
  const urls = new Set<string>();
  visitTextNodes(nodes, (node) => { if (node.type === 'link' && node.preview) urls.add(node.url); });
  return [...urls];
};

/** Why a text is too long to be sent, or null. Longer messages from before the limit are still shown. */
export const getLengthProblem = (content: string): string | null =>
  content.length > MAX_MESSAGE_LENGTH ? `Messages can have at most ${MAX_MESSAGE_LENGTH} characters, this one has ${content.length}` : null;
