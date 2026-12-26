import { EXPRESSION_RULES, MAX_SOUND_SECONDS } from './expressions'

const HEADER = 44
const FADE_SECONDS = 0.02

/** How many samples of a sound are used. The rest is cut off. */
export const soundLength = (samples: number, rate: number): number => Math.min(samples, Math.floor(MAX_SOUND_SECONDS * rate))

/** Writes a plain 16 bit WAV file. It is mono if there is no space for two channels. Ends that were cut fade out. */
export const encodeWav = (source: readonly Float32Array[], rate: number, isCut: boolean): Uint8Array => {
  const length = soundLength(source[0]?.length ?? 0, rate)
  const channels = source.length > 1 && length * 4 + HEADER <= EXPRESSION_RULES.sound.bytes ? 2 : 1
  const size = length * channels * 2
  const file = new Uint8Array(HEADER + size)
  const view = new DataView(file.buffer)
  const write = (at: number, text: string) => { for (let index = 0; index < text.length; index++) view.setUint8(at + index, text.charCodeAt(index)) }
  write(0, 'RIFF')
  view.setUint32(4, 36 + size, true)
  write(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, size, true)

  const fade = isCut ? Math.min(length, Math.floor(FADE_SECONDS * rate)) : 0
  let at = HEADER
  for (let index = 0; index < length; index++) {
    const gain = index >= length - fade ? (length - index) / fade : 1
    for (let channel = 0; channel < channels; channel++) {
      let sample = 0
      if (channels === 2) sample = source[channel]![index]!
      else for (const part of source) sample += part[index]! / source.length
      view.setInt16(at, Math.round(Math.max(-1, Math.min(1, sample * gain)) * 0x7fff), true)
      at += 2
    }
  }
  return file
}
