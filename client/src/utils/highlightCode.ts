import { escapeHtml } from './escapeHtml'

/**
 * A small highlighter for code blocks. It only tells comments, strings, numbers, keywords and names apart, and every
 * pattern reads on from where the last one ended, so that no code takes long.
 */
type Rule = readonly [pattern: RegExp, className: string]

const MAX_LENGTH = 20_000
const words = (list: string, flags = '') => new RegExp(`(?:${list.split(' ').join('|')})(?![\\w$])`, `y${flags}`)

const LINE_COMMENT = /\/\/[^\n]*/y
const BLOCK_COMMENT = /\/\*[^]*?(?:\*\/|$)/y
const HASH_COMMENT = /#[^\n]*/y
const STRING = /"(?:[^"\\\n]|\\[^])*"?|'(?:[^'\\\n]|\\[^])*'?/y
const TEMPLATE = /`(?:[^`\\]|\\[^])*`?/y
const NUMBER = /(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?)[a-z%]*/iy
const CALL = /[A-Za-z_$][\w$]*(?=\()/y
const TYPE = /[A-Z][\w$]*/y
const WORD = /[A-Za-z_$][\w$]*/y
const LITERALS = 'true false null undefined nil None True False NULL nullptr this self super'

const code = (keywords: string, ...extra: Rule[]): Rule[] => [
  ...extra, [STRING, 's'], [NUMBER, 'n'], [words(LITERALS), 'n'], [words(keywords), 'k'], [CALL, 'f'], [TYPE, 't'], [WORD, '']
]
const SLASHES: Rule[] = [[LINE_COMMENT, 'c'], [BLOCK_COMMENT, 'c']]
const HASH: Rule = [HASH_COMMENT, 'c']

const script = code('abstract any as async await boolean break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let namespace new never number object of private protected public readonly return satisfies set static string switch symbol throw try type typeof unknown var void while with yield', ...SLASHES, [TEMPLATE, 's'])
const cFamily = code('abstract alignas and as async auto await base bool break byte case catch char class const constexpr continue decimal default defer delegate delete do double else enum event explicit export extends extern final finally float fn for foreach friend func fun go goto guard if impl implements import in init inline instanceof int interface internal is let lock long loop match mod module move mut namespace new noexcept not object operator or out override package params private protected protocol pub public readonly record ref register return sealed select short signed sizeof static struct suspend switch synchronized template throw throws trait try type typedef typename union unsafe unsigned using val var virtual void volatile when where while yield',
  ...SLASHES, [/#(?:include|define|if|ifdef|ifndef|else|elif|endif|pragma|region|undef)\b[^\n]*/y, 'k'], [/@\w+/y, 'f'], [TEMPLATE, 's'])
const php = code('abstract and array as break case catch class clone const continue declare default do echo else elseif enum extends final finally fn for foreach function global if implements include instanceof interface isset match namespace new or private protected public readonly require require_once return static switch throw trait try unset use var while yield',
  [/<\?(?:php|=)?|\?>/y, 'k'], ...SLASHES, HASH, [/\$\w+/y, 't'])
const python = code('and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield',
  HASH, [/"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)/y, 's'], [/@[\w.]+/y, 'f'])
const ruby = code('alias and begin break case class def defined do else elsif end ensure for if in module next not or redo rescue retry return then undef unless until when while yield', HASH, [/:\w+/y, 's'], [/@{1,2}\w+/y, 't'])
const shell = code('case do done elif else esac exit export fi for function if in local return select set source then unset until while alias cd echo sudo', HASH, [/\$(?:\w+|\{[^}\n]*\}?)/y, 't'], [/-{1,2}[A-Za-z][\w-]*/y, 'n'])
const sql: Rule[] = [[/--[^\n]*/y, 'c'], [BLOCK_COMMENT, 'c'], [STRING, 's'], [TEMPLATE, 's'], [NUMBER, 'n'],
  [words('add all alter and as asc begin between by case check column commit constraint create cross database default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references replace returning right rollback select set table then transaction trigger union unique update values view when where with', 'i'), 'k'],
  [CALL, 'f'], [WORD, '']]
const json: Rule[] = [...SLASHES, [/"(?:[^"\\\n]|\\[^])*"(?=[ \t]*:)/y, 't'], [STRING, 's'], [/-?\d[\d.eE+-]*/y, 'n'], [words('true false null'), 'n']]
const css: Rule[] = [[BLOCK_COMMENT, 'c'], [STRING, 's'], [/@[\w-]+/y, 'k'], [/#[\da-f]{3,8}(?![\w-])/iy, 'n'], [/-?\d[\d.]*[a-z%]*/iy, 'n'],
  [/--?[A-Za-z][\w-]*(?=[ \t]*:)|[a-z][\w-]*(?=[ \t]*:[ \t])/y, 't'], [/[A-Za-z-][\w-]*(?=\()/y, 'f'], [/[.#&]?[A-Za-z_-][\w-]*/y, '']]
const markup: Rule[] = [[/<!--[^]*?(?:-->|$)/y, 'c'], [/<\/?[A-Za-z][\w:.-]*|<![A-Za-z]+|\/?>/y, 'k'], [/[@:#A-Za-z_][\w:.@-]*(?==)/y, 't'], [/"[^"<>]*"|'[^'<>]*'/y, 's'], [/&[#\w]{1,32};/y, 'n'], [/[@:#\w.-]+/y, '']]
const config: Rule[] = [HASH, [/;[^\n]*/y, 'c'], [/\[[^\]\n]*\]/y, 'k'], [/[\w.-]+(?=[ \t]*[:=])/y, 't'], [STRING, 's'], [words('true false null yes no on off'), 'n'], [NUMBER, 'n'], [/[\w.-]+/y, '']]

const LANGUAGES: [names: string, rules: Rule[]][] = [
  ['js javascript mjs cjs jsx ts typescript tsx', script],
  ['c h cpp c++ hpp cc cs csharp c# java kotlin kt go golang rust rs swift dart scala zig glsl hlsl', cFamily],
  ['php', php], ['py python', python], ['rb ruby', ruby],
  ['sh bash shell zsh console ps1 powershell dockerfile', shell],
  ['sql sqlite mysql postgres postgresql', sql],
  ['json json5 jsonc', json], ['css scss less', css],
  ['html xml svg vue xhtml svelte', markup],
  ['yaml yml toml ini conf env properties', config]
]
const rulesByLanguage = new Map(LANGUAGES.flatMap(([names, rules]) => names.split(' ').map((name): [string, Rule[]] => [name, rules])))

const highlightDiff = (text: string) => text.split('\n').map((line) => {
  const className = line.startsWith('@@') ? 'k' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''
  return className ? `<span class="hl-${className}">${escapeHtml(line)}</span>` : escapeHtml(line)
}).join('\n')

/** The code as HTML with colours, or null for languages it does not know. */
export const highlightCode = (text: string, language: string): string | null => {
  if (text.length > MAX_LENGTH) return null
  if (language === 'diff' || language === 'patch') return highlightDiff(text)
  const rules = rulesByLanguage.get(language)
  if (!rules) return null
  let html = ''
  let plainStart = 0
  let at = 0
  while (at < text.length) {
    let next = at + 1
    for (const [pattern, className] of rules) {
      pattern.lastIndex = at
      const match = pattern.exec(text)
      if (!match?.[0]) continue
      next = at + match[0].length
      if (className) {
        html += `${escapeHtml(text.slice(plainStart, at))}<span class="hl-${className}">${escapeHtml(match[0])}</span>`
        plainStart = next
      }
      break
    }
    at = next
  }
  return html + escapeHtml(text.slice(plainStart))
}
