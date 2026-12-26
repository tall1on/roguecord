/**
 * A name as others see it: one line, and without characters that are invisible or turn the text around, which could
 * hide what stands next to it. Only the one that joins emojis stays.
 */
export const cleanName = (value: string): string =>
  value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/(?!\u200d)[\p{Cf}\u115f\u1160\u3164\uffa0]/gu, '').replace(/\s+/g, ' ').trim();
