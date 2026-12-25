import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { loadModules } from './loadModule.mjs'

let text, html, highlight
before(async () => {
  [text, html, highlight] = await loadModules('/src/utils/messageText.ts', '/src/utils/messageHtml.ts', '/src/utils/highlightCode.ts')
})

const names = {
  users: new Map([['u1', { name: 'Anna', color: '#ff0000' }], ['u2', { name: '<b>"x"</b>', color: 'red;background:url(x)' }]]),
  roles: new Map([['r1', { name: 'Crew', color: null }]]),
  channels: new Map([['c1', 'general']]),
}
const all = { users: ['u1'], roles: ['r1'], everyone: true }
const render = (content, mentions = all) => html.renderMessageHtml(content, names, mentions)
/** The HTML with only the names of its tags. */
const tags = (content) => render(content).replace(/<(\/?\w+)[^>]*>/g, '<$1>')
const plain = (content, options) => text.toPlainText(content, names, options)

const cases = [
  ['hello', 'hello'],
  ['**a**', '<strong>a</strong>'],
  ['*a* _b_', '<em>a</em> <em>b</em>'],
  ['__a__ ~~b~~', '<u>a</u> <s>b</s>'],
  ['***a***', '<em><strong>a</strong></em>', '<strong><em>a</em></strong>'],
  ['**a *b* c**', '<strong>a <em>b</em> c</strong>'],
  ['snake_case_name', 'snake_case_name'],
  ['2 * 3 * 4', '2 * 3 * 4'],
  ['**open', '**open'],
  ['****', '****'],
  ['**', '**'],
  ['\\*a\\*', '*a*'],
  ['\\\\', '\\'],
  ['a\\b', 'a\\b'],
  ['`**a**`', '<code>**a**</code>'],
  ['``a`b``', '<code>a`b</code>'],
  ['`open', '`open'],
  ['# One\ntext', '<h3>One</h3>text'],
  ['## Two', '<h4>Two</h4>'],
  ['### Three', '<h5>Three</h5>'],
  ['#### Four', '#### Four'],
  ['#no', '#no'],
  ['> a\n> b\nc', '<blockquote>a\nb</blockquote>c'],
  ['>>> a\nb', '<blockquote>a\nb</blockquote>'],
  ['>no', '&gt;no'],
  ['- a\n- b', '<ul><li>a</li><li>b</li></ul>'],
  ['- a\n  - b\n- c', '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>'],
  ['3. a\n4. b', '<ol><li>a</li><li>b</li></ol>'],
  ['||**a**||', '<span><span><strong>a</strong></span></span>'],
]
for (const [input, ...expected] of cases) {
  test(`shows ${JSON.stringify(input)}`, () => assert.ok(expected.includes(tags(input)), tags(input)))
}

test('code blocks keep their text and name their language', () => {
  const result = render('```ts\nconst a = "<b>"\n```after')
  assert.match(result, /<code data-lang="ts">const a = &quot;&lt;b&gt;&quot;<\/code><\/pre><\/div>after/)
  assert.match(render('```\nx\n```'), /<pre><code>x<\/code>/)
  assert.match(render('```one line```'), /<code>one line<\/code>/)
})

test('links are only http and https, and hidden targets are marked', () => {
  assert.match(render('see https://a.example/x_y_z?q=1&r=2.'), /href="https:\/\/a\.example\/x_y_z\?q=1&amp;r=2"[^>]*>https:\/\/a\.example\/x_y_z\?q=1&amp;r=2<\/a>\.$/)
  assert.match(render('(https://a.example/b_(c))'), /href="https:\/\/a\.example\/b_\(c\)"/)
  const masked = render('[click](https://evil.example/a)')
  assert.match(masked, /href="https:\/\/evil\.example\/a"/)
  assert.match(masked, /title="https:\/\/evil\.example\/a" data-masked/)
  for (const honest of ['[a.example](https://a.example/x)', '[a.example/x](https://a.example/x)', 'https://a.example', 'HTTPS://A.example/B']) {
    assert.doesNotMatch(render(honest), /data-masked/, honest)
  }
  for (const lie of ['[good.example](https://evil.example)', '[a.example.evil](https://a.example)', '[a.example](https://a.example.evil)', 'https://good.example@evil.example/', 'https://аpple.example/']) {
    assert.match(render(lie), /data-masked/, lie)
  }
  for (const bad of ['[a](javascript:alert(1))', '[a](data:text/html,x)', '[a](//evil.example)', '[a](JaVaScRiPt:alert(1))', 'javascript:alert(1)', '<javascript:alert(1)>', '[a](vbscript:x)', '[a](https://)', 'https://']) {
    assert.doesNotMatch(render(bad), /<a/, bad)
  }
  // A text that looks like another address does not become a masked link.
  assert.doesNotMatch(render('[https://good.example](https://evil.example)'), /href="https:\/\/evil\.example\/"[^>]*>https:\/\/good/)
})

test('previews are only for links that show', () => {
  const links = (content) => text.findPreviewLinks(text.parseMessageText(content))
  assert.deepEqual(links('https://a.example https://a.example [x](https://b.example)'), ['https://a.example', 'https://b.example'])
  assert.deepEqual(links('<https://a.example> [x](<https://b.example>) ||https://c.example|| `https://d.example` ```\nhttps://e.example```'), [])
})

test('mentions show names, and only what the server allowed', () => {
  assert.match(render('<@u1>'), /<span class="msg-mention role-color" style="color:#ff0000;background-color:#ff000026" role="button" tabindex="0" data-user="u1">@Anna<\/span>/)
  assert.match(render('<@!u1>'), /@Anna/)
  assert.match(render('<#c1>'), /role="button" tabindex="0" data-channel="c1">#general/)
  assert.equal(render('<#hidden>'), '<span class="msg-mention">#unknown channel</span>')
  assert.equal(render('<@gone>'), '<span class="msg-mention">@unknown-user</span>')
  assert.match(render('<@&r1> @everyone @here'), /msg-mention[^>]*>@Crew.*msg-mention">@everyone.*msg-mention">@here/)
  assert.equal(render('<@&r1> @everyone @here', { users: [], roles: [], everyone: false }), '@Crew @everyone @here')
  assert.equal(render('@everyone', null), '@everyone')
  assert.equal(render('<@&gone>'), '@deleted-role')
  assert.equal(render('`<@u1>` \\<@u1>'), '<code class="msg-code">&lt;@u1&gt;</code> &lt;@u1&gt;')
  for (const id of ['constructor', '__proto__', 'toString']) assert.equal(render(`<@${id}>`), '<span class="msg-mention">@unknown-user</span>')
})

test('names and colours cannot bring markup with them', () => {
  assert.equal(render('<@u2>'), '<span class="msg-mention" role="button" tabindex="0" data-user="u2">@&lt;b&gt;&quot;x&quot;&lt;/b&gt;</span>')
})

/** Walks over the HTML and fails for everything that `messageHtml` cannot have written itself. */
const checkHtml = (result, input) => {
  const allowed = {
    strong: [], em: [], u: [], s: [], li: [], pre: [], h3: ['class'], h4: ['class'], h5: ['class'], ul: ['class'], blockquote: ['class'], div: ['class'],
    ol: ['class', 'start'], code: ['class', 'data-lang'], button: ['type', 'data-copy', 'aria-label'],
    a: ['href', 'target', 'rel', 'class', 'title', 'data-masked'],
    span: ['class', 'role', 'tabindex', 'aria-label', 'aria-hidden', 'inert', 'style', 'data-user', 'data-channel'],
  }
  const open = []
  const rest = result.replace(/<(\/?)([a-z]\w*)((?: [a-z-]+(?:="[^"<>]*")?)*)>/g, (_, end, tag, attributes) => {
    assert.ok(allowed[tag], `tag ${tag} from ${input}`)
    if (end) assert.equal(open.pop(), tag, `order of ${result}`)
    else open.push(tag)
    for (const [, name, value] of attributes.matchAll(/ ([a-z-]+)(?:="([^"]*)")?/g)) {
      assert.ok(allowed[tag].includes(name), `attribute ${name} of ${tag} from ${input}`)
      if (name === 'href') assert.match(value, /^https?:\/\//)
    }
    return ''
  })
  assert.deepEqual(open, [], input)
  assert.doesNotMatch(rest, /[<>"']/, input)
}

test('no input brings its own HTML', () => {
  const attacks = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg onload=alert(1)>', '&lt;script&gt;', '<!--', ']]>', '</div></p>',
    'https://a.example/"onmouseover="alert(1)', "https://a.example/'onclick='x", 'https://a.example/<script>', 'https://a.example/`x`', '<https://a.example/"x>',
    '[a"b](https://a.example/"x" "onclick=alert(1)")', '[<img src=x>](https://a.example)', '[a](https://a.example/\u0000)', '[a](https://a.example/\n"x)',
    '```"><script>\nx```', '```x" onload="y\ncode```', '```js\n</code></pre><script>x</script>```', '`</code><script>`', '# <script>x</script>',
    '> <img onerror=x>', '- <img onerror=x>', '||<img onerror=x>||', '<@"onclick=x>', '<@u1" onclick="x>', '<#c1><script>', '<@&r1"x>', '**<b>**', '\\<script>', '1. "x"',
  ]
  for (const attack of attacks) {
    checkHtml(render(attack), attack)
    checkHtml(render(`**__||${attack}||__**`), attack)
    checkHtml(render(`> - ${attack}\n${attack}`), attack)
  }
})

test('random markup always gives well-formed HTML and never loses text', () => {
  const pieces = ['*', '**', '***', '_', '__', '~~', '||', '`', '``', '```', '```js\n', '\n', '\n\n', '> ', '>>> ', '# ', '## ', '- ', '  - ', '1. ', '[', ']', '](', ')', '(', '\\', ' ',
    'https://a.example/x', '<https://b.example>', '(https://c.example)', '<@u1>', '<@u2>', '<#c1>', '<@&r1>', '@everyone', '@here', '<b>', '"', "'", '&', 'word', 'ä', '😀', 'http://', '¯\\_(ツ)_/¯', '\r\n', '\u0000']
  let seed = 7
  const random = (max) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % max
  for (let round = 0; round < 6000; round++) {
    const input = Array.from({ length: 1 + random(24) }, () => pieces[random(pieces.length)]).join('')
    checkHtml(render(input), JSON.stringify(input))
    const count = (value) => value.replace(/<[^>]*>/g, '').split('word').length
    assert.equal(count(render(input)), count(input), JSON.stringify(input))
    plain(input)
    plain(input, { preview: true })
  }
})

test('hostile texts take linear time and limited depth', () => {
  const patterns = ['*', '_', '**a', '*a ', '_a ', '|| a ', '~~', '`', '`a', '``a', '```', '[', '[a](', '[a](https://', '](', '<', '<@', '<https://', '> ', '>>> ', '# ', '- ', '  - ', '1. ', '\\', 'https://', 'http://a.b/(', '@everyone', '*_', '**__~~||', '((((', '\n', '> - # ', ')', '¯']
  for (const pattern of patterns) {
    const time = (length) => {
      const input = pattern.repeat(Math.ceil(length / pattern.length))
      const start = performance.now()
      html.renderMessageHtml(input, names, all)
      text.toPlainText(input, names)
      return performance.now() - start
    }
    time(20_000)
    const duration = time(200_000)
    assert.ok(duration < 3000, `${JSON.stringify(pattern)} took ${Math.round(duration)} ms`)
  }
  assert.doesNotThrow(() => render('  - '.repeat(5000)))
  assert.doesNotThrow(() => render(Array.from({ length: 2000 }, (_, index) => `${' '.repeat(index)}- a`).join('\n')))
})

test('plain text has names and no markup', () => {
  assert.equal(plain('**hi** <@u1> in <#c1>, <@&r1> `code` [text](https://a.example) https://b.example'), 'hi @Anna in #general, @Crew code text https://b.example')
  assert.equal(plain('<@gone> <#gone> <@&gone>'), '@unknown-user #unknown channel @deleted-role')
  assert.equal(plain('# Title\ntext\n- a\n  - b\n1. c\nend'), 'Title\ntext\n• a\n  • b\n1. c\nend')
  assert.equal(plain('> quote\nanswer'), 'quote\nanswer')
  assert.equal(plain('a\n```js\nx\ny\n```\nb'), 'a\nx\ny\nb')
  assert.equal(plain('the ||secret||'), 'the secret')
  assert.equal(plain('the ||secret||\n**end**', { preview: true }), 'the (spoiler) end')
  assert.equal(plain('  '), '')
})

test('code gets colours without changing its text', () => {
  const strip = (value) => value.replace(/<\/?span[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  const samples = {
    ts: 'const a: Foo = await load(`x ${1}`, "y\\"z", 0xff) // done\n/* open', python: '@dec\ndef f(x):\n  """doc"""\n  return None # c', html: '<!-- c --><a href="x" @click=\'y\'>t &amp; u</a>',
    css: '.a:hover { color: #fff; --x: calc(1px + 2em) }', json: '{"a": [1, -2.5e3, true, "b"]}', sql: "SELECT * FROM t WHERE a = 'x' -- c", bash: 'echo "$HOME" --flag # c', diff: '@@ 1 @@\n+a\n-b\n c',
    yaml: 'key: value # c\n- "x"', php: '<?php $a = foo("x"); ?>', cpp: '#include <a>\nint main() { return 0; }',
  }
  for (const [language, code] of Object.entries(samples)) {
    const result = highlight.highlightCode(code, language)
    assert.equal(strip(result), code, language)
    assert.match(result, /<span class="hl-\w+">/, language)
    assert.doesNotMatch(result.replace(/<\/?span(?: class="hl-\w+")?>/g, ''), /[<>"']/, language)
  }
  assert.equal(highlight.highlightCode('x', 'klingon'), null)
  assert.equal(highlight.highlightCode('x', 'constructor'), null)
  assert.match(highlight.highlightCode('const x = 1', 'js'), /hl-k">const<\/span> x = <span class="hl-n">1/)
})

test('hostile code does not take long either', () => {
  for (const language of ['ts', 'c', 'php', 'python', 'ruby', 'sh', 'sql', 'json', 'css', 'html', 'yaml', 'diff']) {
    for (const pattern of ['a', '"', "'", '`', '/*', '/', '<', '<!--', '-', ':', '.', '@', '#', '${', '\\', '0', '0x', 'a ', '"\\', '"""', '[', '&', ' ', '"a\n', 'a(', '=']) {
      const code = pattern.repeat(20_000 / pattern.length)
      const start = performance.now()
      highlight.highlightCode(code, language)
      const duration = performance.now() - start
      assert.ok(duration < 1000, `${language} ${JSON.stringify(pattern)} took ${Math.round(duration)} ms`)
    }
  }
})
