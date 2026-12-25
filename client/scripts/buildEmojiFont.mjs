/**
 * Made src/assets/fonts/twemoji.woff2 from the file of the npm package twemoji-colr-font 15.0.3.
 *
 * That font joins sequences such as 🏴‍☠️ and 👩‍⚕️ only with their variation selectors (U+FE0F). Chromium takes them out
 * before it asks the font, and shows two emojis. This adds the same rules without them.
 *
 * node scripts/buildEmojiFont.mjs <original.woff2> <new.woff2>, with `npm install --no-save wawoff2` before.
 */
import fs from 'node:fs'
import wawoff2 from 'wawoff2'

const VARIATION_SELECTOR = 0xfe0f
const [source, target] = process.argv.slice(2)
const font = Buffer.from(await wawoff2.decompress(fs.readFileSync(source)))
const u16 = (offset) => font.readUInt16BE(offset)
const u32 = (offset) => font.readUInt32BE(offset)

const tables = new Map()
for (let i = 0; i < u16(4); i++) {
  const entry = 12 + i * 16
  const start = u32(entry + 8)
  tables.set(font.toString('latin1', entry, entry + 4), { start, data: font.subarray(start, start + u32(entry + 12)) })
}

/** The glyph of a character, from the cmap subtable for all of Unicode (3/10, format 12). */
const glyphOf = (character) => {
  const cmap = tables.get('cmap').start
  for (let i = 0; i < u16(cmap + 2); i++) {
    if (u16(cmap + 4 + i * 8) !== 3 || u16(cmap + 6 + i * 8) !== 10) continue
    const subtable = cmap + u32(cmap + 8 + i * 8)
    for (let group = subtable + 16; group < subtable + 16 + u32(subtable + 12) * 12; group += 12) {
      if (character >= u32(group) && character <= u32(group + 4)) return u32(group + 8) + character - u32(group)
    }
  }
  throw new Error('The font has no such character')
}

const list = (offset, count, step = 2) => Array.from({ length: count }, (_, i) => u16(offset + i * step))

const gsub = tables.get('GSUB')
const lookups = gsub.start + u16(gsub.start + 8)
const lookup = lookups + u16(lookups + 2)
const subtable = lookup + u16(lookup + 6)
if (u16(lookups) !== 1 || u16(lookup) !== 4 || u16(lookup + 4) !== 1) throw new Error('Expected one lookup for ligatures')
const coverage = subtable + u16(subtable + 2)
const firsts = u16(coverage) === 1
  ? list(coverage + 4, u16(coverage + 2))
  : list(coverage + 4, u16(coverage + 2), 6).flatMap((from, i) =>
    Array.from({ length: u16(coverage + 6 + i * 6) - from + 1 }, (_, n) => from + n))

const selector = glyphOf(VARIATION_SELECTOR)
let added = 0
const sets = firsts.map((_, i) => {
  const set = subtable + u16(subtable + 6 + i * 2)
  const rules = list(set + 2, u16(set)).map((offset) => ({ glyph: u16(set + offset), rest: list(set + offset + 4, u16(set + offset + 2) - 1) }))
  const known = new Set(rules.map(({ rest }) => rest.join()))
  for (const { glyph, rest } of [...rules]) {
    const plain = rest.filter((part) => part !== selector)
    if (!plain.length || known.has(plain.join())) continue
    known.add(plain.join())
    rules.push({ glyph, rest: plain })
    added++
  }
  // The first rule that fits wins.
  rules.sort((a, b) => b.rest.length - a.rest.length)
  const parts = rules.map(({ glyph, rest }) => words(glyph, rest.length + 1, ...rest))
  let offset = 2 + rules.length * 2
  const offsets = parts.map((part) => (offset += part.length) - part.length)
  return Buffer.concat([words(rules.length, ...offsets), ...parts])
})

function words(...values) {
  const buffer = Buffer.alloc(values.length * 2)
  values.forEach((value, i) => buffer.writeUInt16BE(value, i * 2))
  return buffer
}

const newCoverage = words(1, firsts.length, ...firsts)
let offset = 6 + sets.length * 2 + newCoverage.length
const setOffsets = sets.map((set) => (offset += set.length) - set.length)
tables.get('GSUB').data = Buffer.concat([
  font.subarray(gsub.start, subtable), words(1, 6 + sets.length * 2, sets.length, ...setOffsets), newCoverage, ...sets
])

const padded = (data) => Buffer.concat([data, Buffer.alloc(-data.length & 3)])
const checksum = (data) => {
  let sum = 0
  for (let i = 0; i < data.length; i += 4) sum = (sum + data.readUInt32BE(i)) >>> 0
  return sum
}

const head = tables.get('head').data = Buffer.from(tables.get('head').data)
head.writeUInt32BE(0, 8)
const header = Buffer.from(font.subarray(0, 12 + tables.size * 16))
let position = header.length
const bodies = []
;[...tables.values()].forEach(({ data }, i) => {
  const body = padded(data)
  header.writeUInt32BE(checksum(body), 12 + i * 16 + 4)
  header.writeUInt32BE(position, 12 + i * 16 + 8)
  header.writeUInt32BE(data.length, 12 + i * 16 + 12)
  bodies.push(body)
  position += body.length
})
const headStart = header.readUInt32BE(12 + [...tables.keys()].indexOf('head') * 16 + 8)
const result = Buffer.concat([header, ...bodies])
result.writeUInt32BE((0xb1b0afba - checksum(result)) >>> 0, headStart + 8)

fs.writeFileSync(target, await wawoff2.compress(result))
console.log(`${added} rules added`)
