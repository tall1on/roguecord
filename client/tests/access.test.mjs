import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { before } from 'node:test'
import { hexToOklch } from '../src/utils/color.ts'
import { createInviteLink, parseInviteCode, parseServerInput } from '../src/utils/inviteLink.ts'
import {
  blocksTyping, findConflicts, formatBinding, isBinding, KEYBINDS, matchesBinding, readBinding, toGlobalShortcut, worksWhileTyping
} from '../src/utils/keybinds.ts'
import { searchSwitcher } from '../src/utils/quickSwitcherCore.ts'
import { loadModules } from './loadModule.mjs'

let nextUnmute, resolveNotifications, wantsNotification
before(async () => { [{ nextUnmute, resolveNotifications, wantsNotification }] = await loadModules('/src/utils/notificationRules.ts') })

test('invite links carry address and code, and addresses still work', () => {
  const link = createInviteLink('wss://chat.example:1337', 'ABCD2345EFGH')
  assert.equal(link, 'wss://chat.example:1337/invite/ABCD2345EFGH')
  assert.deepEqual(parseServerInput(`  ${link}/ `), { address: 'wss://chat.example:1337', code: 'ABCD2345EFGH' })
  assert.deepEqual(parseServerInput('https://chat.example/invite/abcd-2345-efgh'), { address: 'wss://chat.example', code: 'ABCD2345EFGH' })
  assert.deepEqual(parseServerInput('localhost/invite/AB23'), { address: 'localhost', code: 'AB23' })
  assert.deepEqual(parseServerInput('ws://host:5/path/invite/AB23'), { address: 'ws://host:5/path', code: 'AB23' })
  assert.deepEqual(parseServerInput('chat.example:99'), { address: 'chat.example:99', code: null })
  assert.deepEqual(parseServerInput(''), { address: '', code: null })
  assert.equal(parseInviteCode(link), 'ABCD2345EFGH')
  assert.equal(parseInviteCode(' abcd 2345-efgh '), 'ABCD2345EFGH')
})

const key = (code, held = '') => ({
  code, ctrlKey: held.includes('c'), altKey: held.includes('a'), shiftKey: held.includes('s'), metaKey: held.includes('m')
})

test('keys are read, compared and shown', () => {
  assert.equal(readBinding(key('KeyM', 'sc')), 'Ctrl+Shift+KeyM')
  assert.equal(readBinding(key('ControlRight', 'c')), 'ControlRight')
  assert.equal(readBinding(key('')), '')
  assert.ok(matchesBinding('Ctrl+KeyK', key('KeyK', 'c')))
  assert.ok(!matchesBinding('Ctrl+KeyK', key('KeyK', 'cs')))
  assert.ok(!matchesBinding('KeyV', key('KeyV', 's')))
  assert.ok(matchesBinding('KeyV', key('KeyV', 's'), true), 'talking also works while running')
  assert.ok(!matchesBinding('', key('')))
  for (const { fallback } of KEYBINDS) assert.ok(isBinding(fallback), fallback)
  for (const wrong of [5, null, 'Ctrl', 'Shift+Ctrl+KeyM', 'KeyM+Ctrl', 'Ctrl+ControlRight', '<b>', 'Ctrl+']) assert.ok(!isBinding(wrong), String(wrong))
  assert.equal(formatBinding('Ctrl+Shift+KeyM'), 'Ctrl+Shift+M')
  assert.equal(formatBinding('KeyZ', new Map([['KeyZ', 'y']])), 'Y')
  assert.equal(formatBinding('Alt+ArrowUp'), 'Alt+Up')
  assert.equal(formatBinding('ControlRight'), 'Right Ctrl')
  assert.equal(formatBinding(''), 'Not set')
  assert.ok(worksWhileTyping('Alt+KeyR') && worksWhileTyping('F8') && !worksWhileTyping('KeyV') && !worksWhileTyping('Shift+KeyV'))
})

test('conflicts are found, and the default keys have none', () => {
  const defaults = Object.fromEntries(KEYBINDS.map(({ id, fallback }) => [id, fallback]))
  for (const { id } of KEYBINDS) assert.deepEqual(findConflicts(defaults, id), [])
  const changed = { ...defaults, pushToMute: 'KeyV' }
  assert.deepEqual(findConflicts(changed, 'pushToTalk'), ['pushToMute'])
  assert.deepEqual(findConflicts({ ...defaults, nextChannel: '' }, 'pushToMute'), [], 'not set is no conflict')
})

test('global keys use the names of the plugin', () => {
  assert.equal(toGlobalShortcut('Ctrl+Meta+KeyM'), 'Ctrl+Super+KeyM')
  assert.equal(toGlobalShortcut('ControlRight'), null)
  assert.equal(toGlobalShortcut(''), null)
  assert.ok(blocksTyping('KeyV') && blocksTyping('Space'))
  assert.ok(!blocksTyping('F13') && !blocksTyping('Ctrl+KeyV') && !blocksTyping('ScrollLock'))
})

const setting = (channel_id, values) => ({ channel_id, level: null, suppress_everyone: null, muted_until: null, ...values })
const me = { id: 'me', role_ids: ['mods'] }
const message = (mentions) => ({ mentions: { users: [], roles: [], everyone: false, ...mentions } })
const wants = (settings, mentions, channel = 'a', now = 100) => wantsNotification(message(mentions), me, resolveNotifications(settings, channel, now))

test('notification settings: the channel first, then the server, then everything', () => {
  assert.equal(wants([]), true)
  const mentions = [setting(null, { level: 'mentions' })]
  assert.equal(wants(mentions), false)
  assert.equal(wants(mentions, { users: ['me'] }), true)
  assert.equal(wants(mentions, { roles: ['mods'] }), true)
  assert.equal(wants(mentions, { users: ['you'], roles: ['others'] }), false)
  assert.equal(wantsNotification({}, me, resolveNotifications(mentions, 'a', 0)), false, 'a server without mentions')
  assert.equal(wants([...mentions, setting('a', { level: 'all' })]), true)
  assert.equal(wants([setting('a', { level: 'none' })], { users: ['me'] }), false)
  assert.equal(wants([setting('b', { level: 'none' })]), true)
})

test('@everyone can be ignored, which other mentions are not affected by', () => {
  const settings = [setting(null, { level: 'mentions', suppress_everyone: true })]
  assert.equal(wants(settings, { everyone: true }), false)
  assert.equal(wants(settings, { everyone: true, users: ['me'] }), true)
  assert.equal(wants([...settings, setting('a', { suppress_everyone: false })], { everyone: true }), true)
})

test('a mute ends by itself, or never', () => {
  assert.equal(wants([setting('a', { muted_until: 200 })], { users: ['me'] }), false)
  assert.equal(wants([setting('a', { muted_until: 200 })], {}, 'a', 200), true)
  assert.equal(wants([setting(null, { muted_until: 0 }), setting('a', { level: 'all' })]), false)
  assert.equal(nextUnmute([setting('a', { muted_until: 300 }), setting('b', { muted_until: 200 }), setting('c', { muted_until: 0 }), setting('d', { muted_until: 50 })], 100), 200)
  assert.equal(nextUnmute([setting('c', { muted_until: 0 })], 100), null)
})

test('the switcher ranks starts before the middle, and knows its prefixes', () => {
  const entry = (kind, name, more) => ({ kind, id: `${kind}:${name}`, name, detail: '', ...more })
  const entries = [entry('channel', 'off-general'), entry('channel', 'general'), entry('channel', 'Müll', { unread: true }), entry('person', 'Gene'), entry('server', 'Gent')]
  const names = (query) => searchSwitcher(entries, query).map(({ name }) => name)
  assert.deepEqual(names('gen'), ['Gene', 'Gent', 'general', 'off-general'])
  assert.deepEqual(names('general'), ['general', 'off-general'])
  assert.equal(names('')[0], 'Müll', 'unread first')
  assert.deepEqual(names('mull'), ['Müll'])
  assert.deepEqual(names('@'), ['Gene'])
  assert.deepEqual(names('*gen'), ['Gent'])
  assert.deepEqual(names('gnl'), ['general', 'off-general'])
  assert.deepEqual(names('xyz'), [])
})

// --- colours -------------------------------------------------------------

const toLinear = (lightness, chroma, hue) => {
  const a = chroma * Math.cos(hue * Math.PI / 180)
  const b = chroma * Math.sin(hue * Math.PI / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ].map((value) => Math.min(1, Math.max(0, value)))
}
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const contrast = (x, y) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
const hexLuminance = (hex) => luminance([1, 3, 5].map((at) => {
  const value = parseInt(hex.slice(at, at + 2), 16) / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}))

test('colours are converted like in the palette of Tailwind', () => {
  const indigo = hexToOklch('#4f39f6')
  assert.ok(Math.abs(indigo.lightness - 0.511) < 0.005 && Math.abs(indigo.chroma - 0.262) < 0.005 && Math.abs(indigo.hue - 277) < 1)
  assert.equal(hexToOklch('#fff'), null)
  assert.equal(hexToOklch('red'), null)
  assert.ok(hexToOklch('#808080').chroma < 0.001)
})

const css = readFileSync(new URL('../src/theme.css', import.meta.url), 'utf8')

test('white text is readable on every accent colour', () => {
  const [, lightness, chroma] = /--color-indigo-600: oklch\(([\d.]+)% calc\(([\d.]+)/.exec(css)
  for (let hue = 0; hue < 360; hue += 5) {
    for (const strength of [0, 0.5, 1]) {
      const value = contrast(1, luminance(toLinear(lightness / 100, chroma * strength, hue)))
      assert.ok(value >= 4.5, `hue ${hue}, chroma ${strength}: ${value.toFixed(2)}`)
    }
  }
})

test('text is readable in the light theme', () => {
  const block = css.slice(css.indexOf(':root[data-theme="light"] {'), css.indexOf('/* Text on something coloured'))
  const greys = Object.fromEntries([...block.matchAll(/--color-(white|zinc-\d+): (#[0-9a-f]{6})/g)].map(([, name, hex]) => [name, hexLuminance(hex)]))
  // The background of the lists, which is the darkest that text is on for long.
  const background = greys['zinc-950']
  for (const name of ['white', 'zinc-100', 'zinc-200', 'zinc-300', 'zinc-400', 'zinc-500']) {
    assert.ok(contrast(background, greys[name]) >= 4.5, `${name}: ${contrast(background, greys[name]).toFixed(2)}`)
  }
  const colours = [...block.matchAll(/--color-((?:red|rose|orange|amber|green|emerald|cyan|sky|blue|violet|purple|pink|yellow)-[234]00): oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)/g)]
  assert.ok(colours.length > 15)
  for (const [, name, lightness, chroma, hue] of colours) {
    if (name === 'amber-400') continue // Meters and dots, larger than text.
    const value = contrast(background, luminance(toLinear(lightness / 100, Number(chroma), Number(hue))))
    assert.ok(value >= 4.5, `${name}: ${value.toFixed(2)}`)
  }
})
