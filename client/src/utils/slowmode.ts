const plural = (amount: number, unit: string) => `${amount} ${unit}${amount === 1 ? '' : 's'}`

export const formatSlowmode = (seconds: number): string => {
  if (!seconds) return 'Off'
  const parts = [[Math.floor(seconds / 3600), 'hour'], [Math.floor(seconds / 60) % 60, 'minute'], [seconds % 60, 'second']] as const
  return parts.filter(([amount]) => amount > 0).map(([amount, unit]) => plural(amount, unit)).join(' ')
}

/** Time left, such as 0:05 or 1:02:03. */
export const formatCountdown = (seconds: number): string => {
  const pad = (value: number) => String(value).padStart(2, '0')
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export const SLOWMODE_STEPS = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600]

/** The usual choices, and the current one if it is something else. */
export const slowmodeOptions = (current: number): number[] =>
  SLOWMODE_STEPS.includes(current) ? SLOWMODE_STEPS : [...SLOWMODE_STEPS, current].sort((a, b) => a - b)
