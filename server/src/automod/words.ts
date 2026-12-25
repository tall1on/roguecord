import { fold, type Reading } from './text';

const WORD_CHARACTER = /[\p{L}\p{N}]/u;
/** 0 is not known yet, 1 is no, 2 is yes. */
const wordCharacters = new Uint8Array(65536);
const isWordCharacter = (code: number): boolean => {
  if (!wordCharacters[code]) wordCharacters[code] = WORD_CHARACTER.test(String.fromCharCode(code)) ? 2 : 1;
  return wordCharacters[code] === 2;
};
/** Whether a word can begin or end here. */
const isBoundary = (text: string, at: number) =>
  at <= 0 || at >= text.length || !isWordCharacter(text.charCodeAt(at - 1)) || !isWordCharacter(text.charCodeAt(at));

/** For every place in a text, where the word around it begins and ends. */
const wordEdges = (text: string) => {
  const begins = new Int32Array(text.length + 1);
  const ends = new Int32Array(text.length + 1);
  for (let i = 0; i <= text.length; i++) begins[i] = isBoundary(text, i) ? i : begins[i - 1]!;
  for (let i = text.length; i >= 0; i--) ends[i] = isBoundary(text, i) ? i : ends[i + 1]!;
  return { begins, ends };
};

export type WordPattern = {
  /** As it was entered. */
  word: string;
  text: string;
  anyStart: boolean;
  anyEnd: boolean;
};

/** What somebody entered as a word, or why it cannot be one. */
export function readPattern(word: string): WordPattern | string {
  const anyStart = word.startsWith('*');
  const anyEnd = word.length > 1 && word.endsWith('*');
  const core = word.slice(anyStart ? 1 : 0, anyEnd ? -1 : undefined);
  if (core.includes('*')) return `“${word}”: a * can only be at the start or the end`;
  const text = fold(core).trim();
  if (text.length < 2) return `“${word}” is too short`;
  return { word, text, anyStart, anyEnd };
}

export type WordList = { words: readonly WordPattern[]; allowed: readonly WordPattern[] };
type Entry = WordPattern & { list: number; allows: boolean };

/** Shorter words could come together by chance in a row of single letters. */
const MIN_INSIDE_SPELLED = 4;

/**
 * Finds the words of all lists in one pass over a text (Aho-Corasick), so it does not matter how many there are.
 */
export class WordMatcher {
  private readonly entries: Entry[] = [];
  private readonly allows: boolean[];
  private readonly alphabet = new Uint16Array(65536);
  private readonly size: number;
  private readonly edges = new Map<number, number>();
  /** The longest other beginning of a word that ends in the same place. */
  private readonly fallback: Int32Array;
  /** The next one of those that is a whole word, or 0. */
  private readonly nextFound: Int32Array;
  /** The last entry with this text, or -1. */
  private readonly entryAt: Int32Array;
  /** Another entry with the same text, or -1. */
  private readonly sameText: Int32Array;

  constructor(lists: readonly WordList[]) {
    this.allows = lists.map(({ allowed }) => allowed.length > 0);
    lists.forEach(({ words, allowed }, list) => {
      for (const pattern of words) this.entries.push({ ...pattern, list, allows: false });
      for (const pattern of allowed) this.entries.push({ ...pattern, list, allows: true });
    });
    let letters = 0;
    let characters = 0;
    for (const { text } of this.entries) {
      characters += text.length;
      for (let i = 0; i < text.length; i++) this.alphabet[text.charCodeAt(i)] ||= ++letters;
    }
    this.size = letters + 1;

    this.fallback = new Int32Array(characters + 1);
    this.nextFound = new Int32Array(characters + 1);
    this.entryAt = new Int32Array(characters + 1).fill(-1);
    this.sameText = new Int32Array(this.entries.length).fill(-1);
    /** New places in the tree by depth, with where they come from. */
    const levels: { node: number; parent: number; letter: number }[][] = [];
    let nodes = 1;
    this.entries.forEach(({ text }, index) => {
      let node = 0;
      for (let i = 0; i < text.length; i++) {
        const letter = this.alphabet[text.charCodeAt(i)]!;
        let next = this.edges.get(node * this.size + letter);
        if (next === undefined) {
          this.edges.set(node * this.size + letter, next = nodes++);
          (levels[i] ??= []).push({ node: next, parent: node, letter });
        }
        node = next;
      }
      this.sameText[index] = this.entryAt[node]!;
      this.entryAt[node] = index;
    });
    for (const level of levels) {
      for (const { node, parent, letter } of level) {
        const fallback = parent ? this.step(this.fallback[parent]!, letter) : 0;
        this.fallback[node] = fallback;
        this.nextFound[node] = this.entryAt[fallback]! >= 0 ? fallback : this.nextFound[fallback]!;
      }
    }
  }

  private step(from: number, letter: number): number {
    for (let node = from; ; node = this.fallback[node]!) {
      const next = this.edges.get(node * this.size + letter);
      if (next !== undefined) return next;
      if (!node) return 0;
    }
  }

  private isMatch(entry: Entry, { text, spelled }: Reading, start: number, end: number): boolean {
    if (spelled && entry.text.length < 3) return false;
    if (spelled && entry.text.length >= MIN_INSIDE_SPELLED) return true;
    return (entry.anyStart || isBoundary(text, start)) && (entry.anyEnd || isBoundary(text, end));
  }

  /** The first word found for each list that is wanted, by the index of the list. */
  find(readings: readonly Reading[], wanted: (list: number) => boolean): Map<number, string> {
    const result = new Map<number, string>();
    if (this.entries.length) for (const reading of readings) this.findIn(reading, wanted, result);
    return result;
  }

  private findIn(reading: Reading, wanted: (list: number) => boolean, result: Map<number, string>): void {
    const { text } = reading;
    /** For lists with exceptions: what was found, and up to where the exceptions from each place reach. */
    const open = new Map<number, { found: { start: number; end: number; word: string }[]; allowedTo: Int32Array }>();
    let edges: ReturnType<typeof wordEdges> | undefined;
    let node = 0;
    for (let i = 0; i < text.length; i++) {
      const letter = this.alphabet[text.charCodeAt(i)]!;
      node = letter ? this.step(node, letter) : 0;
      for (let at = this.entryAt[node]! >= 0 ? node : this.nextFound[node]!; at; at = this.nextFound[at]!) {
        for (let index = this.entryAt[at]!; index >= 0; index = this.sameText[index]!) {
          const entry = this.entries[index]!;
          const end = i + 1;
          const start = end - entry.text.length;
          if (result.has(entry.list) || !wanted(entry.list) || !this.isMatch(entry, reading, start, end)) continue;
          if (!this.allows[entry.list]) {
            result.set(entry.list, entry.word);
            continue;
          }
          let state = open.get(entry.list);
          if (!state) open.set(entry.list, state = { found: [], allowedTo: new Int32Array(text.length + 1) });
          if (!entry.allows) state.found.push({ start, end, word: entry.word });
          else {
            edges ??= wordEdges(text);
            const from = entry.anyStart ? edges.begins[start]! : start;
            const to = entry.anyEnd ? edges.ends[end]! : end;
            state.allowedTo[from] = Math.max(state.allowedTo[from]!, to);
          }
        }
      }
    }
    for (const [list, { found, allowedTo }] of open) {
      if (!found.length) continue;
      for (let i = 1; i < allowedTo.length; i++) allowedTo[i] = Math.max(allowedTo[i]!, allowedTo[i - 1]!);
      const hit = found.find(({ start, end }) => allowedTo[start]! < end);
      if (hit) result.set(list, hit.word);
    }
  }
}
