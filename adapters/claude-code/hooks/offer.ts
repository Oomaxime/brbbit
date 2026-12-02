// What the play button reads and how much room it takes, for its two
// drawings: `./play.tsx` where the mod draws it itself, a Button elsewhere.
//
// It shows BRBbit's frog, as Claude Code's own header shows its mark: the
// button offers every game, so it carries the project's face and not a game's.

// The frog, drawn in coarse pixels, four to a cell: its two eyes stand above
// a low head. In the first and the last cell one pixel is left unlit, and the
// color behind that cell shows through it: that pixel is the eye.
export const FROG = '▙▄▄▟'

/** The same frog with its eyes shut, for a blink. */
export const FROG_BLINKING = '█▄▄█'

/** The frog's skin: the green of the person's theme. */
export const SKIN = 'success'

/** Its eyes: the color of the person's text, light on a dark theme. */
export const EYE = 'text'

/** A frog in three parts: an eye's cell, the head between, the other eye's cell. */
export const partsOf = (frog: string) => [frog.slice(0, 1), frog.slice(1, -1), frog.slice(-1)] as const

/** The button's word. */
export const WORD = 'play'

// Brackets are how Claude Code draws its own buttons in a terminal: with
// them, the line reads as something to press and not as a status.
export const OPENING = '[ '
export const CLOSING = ' ]'

/** The columns the button takes, on one row. */
export const PLAY_COLUMNS = OPENING.length + FROG.length + 1 + WORD.length + CLOSING.length
