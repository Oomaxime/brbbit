// What the play button reads and how much room it takes, for its two
// drawings: `./play.tsx` where the mod draws it itself, a Button elsewhere.
//
// It is meant to pass unnoticed by anyone but the person at the keyboard: no
// picture, no color, the grey of Claude Code's own hints.

/** The button's word. */
export const WORD = 'play'

// Brackets are how Claude Code draws its own buttons in a terminal: with
// them, the word reads as something to press and not as a status.
export const PLAY = `[ ${WORD} ]`

/** The columns the button takes, on one row. */
export const PLAY_COLUMNS = PLAY.length
