// Bytes of `i32.const maxDf; i32.store 712; local.get; i64.const [min, maxErb]` in df_create*().
const stock = '41 80 80 80 8d 04 36 02 c8 05 20 ?? 42 80 80 80 89 8c 80 80 f8 c1 00';
const tuned = '41 80 80 b0 90 04 36 02 c8 05 20 ?? 42 80 80 c0 8b 8c 80 80 86 c2 00';
const parse = (pattern: string) => pattern.split(' ').map(byte => byte === '??' ? -1 : parseInt(byte, 16));

/**
 * DeepFilterNet picks its stages by estimated signal-to-noise ratio. The package is built with
 * -10/30/20 dB and has no option for it: above 20 dB, any decent microphone, only the coarse band
 * mask runs. The model never learned to use that alone, and it hollows out the voice below 5 kHz,
 * which sounds like sheet metal. With -15/35/35 dB both stages run together or not at all.
 * Returns how many constructors were changed; two are expected.
 */
export function tuneDeepFilter(wasm: Uint8Array): number {
  const from = parse(stock);
  const to = parse(tuned);
  let changed = 0;
  // The least common byte of the pattern keeps the scan of the 34 MB binary short.
  const anchor = from.indexOf(0xc8);
  for (let hit = wasm.indexOf(0xc8); hit >= 0; hit = wasm.indexOf(0xc8, hit + 1)) {
    const start = hit - anchor;
    if (start < 0 || !from.every((byte, i) => byte < 0 || wasm[start + i] === byte)) continue;
    to.forEach((byte, i) => { if (byte >= 0) wasm[start + i] = byte; });
    changed++;
  }
  return changed;
}
