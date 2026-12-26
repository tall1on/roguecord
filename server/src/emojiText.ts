/** Whether a text is nothing but emoji of Unicode. Clients show it as it is. */
export const isUnicodeEmoji = (value: string): boolean => value.length <= 64
  && /^[\p{Extended_Pictographic}\p{Emoji_Component}]+$/u.test(value)
  && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(value);
