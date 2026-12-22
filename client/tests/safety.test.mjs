import assert from 'node:assert/strict'
import test from 'node:test'
import { applyElementVolume } from '../src/utils/audioVolume.ts'

// Like a browser: values outside 0-1 throw.
function mediaElement() {
  let volume = 1
  return { muted: false, get volume() { return volume }, set volume(value) {
    if (!(value >= 0 && value <= 1)) throw new RangeError('IndexSizeError')
    volume = value
  } }
}

test('volumes above 100% are limited instead of throwing, so deafening always completes', () => {
  const audio = mediaElement()
  applyElementVolume(audio, 1.5, true)
  assert.deepEqual([audio.volume, audio.muted], [1, true])
  applyElementVolume(audio, 0.5 * 1.5, false)
  assert.deepEqual([audio.volume, audio.muted], [0.75, false])
  applyElementVolume(audio, -1, false)
  assert.equal(audio.volume, 0)
  applyElementVolume(audio, NaN, false)
  assert.equal(audio.volume, 1)
})

test('status texts and reactions are inserted as text, with emoji still replaced', async () => {
  globalThis.window ??= {}
  const { parseTwemojiTextIntoElement } = await import('../src/directives/twemoji.ts')
  const element = { isConnected: true, innerHTML: '' }
  await parseTwemojiTextIntoElement(element, '😀 <img src=x onerror=alert(1)> "a" & \'b\'')
  assert.match(element.innerHTML, /^<img class="rc-twemoji" draggable="false" alt="😀" src="[^"]*1f600\.svg"\/> &lt;img src=x onerror=alert\(1\)&gt; &quot;a&quot; &amp; &#39;b&#39;$/)
})
