/**
 * Media elements throw when their volume is outside 0-1. Per-person volume goes up to 200% to make
 * up for a lower output volume, so the product has to be limited here.
 */
export function applyElementVolume(audio: Pick<HTMLMediaElement, 'volume' | 'muted'>, volume: number, muted: boolean) {
  audio.muted = muted;
  audio.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
}
