// The colors both drawings of the board share.

/** A color for each seat, from the person's theme. */
const TONES = ['claude', 'suggestion'] as const

export function toneOf(tone: number | null) {
  return tone === null ? undefined : TONES[tone % TONES.length]
}
