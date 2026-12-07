// What moves on the board the mod draws itself. On a board that stands
// upright, a piece that has just arrived falls down its column to where it
// rests, and a line that has just been made blinks once, when the piece that
// made it has landed.
//
// The engine answers positions and knows nothing of this. The drawing keeps
// what the last view held, sees what the next one adds, and a clock moves it
// a frame at a time (`board.tsx`). Nothing moves for a person who asked for
// less motion.

import type { MatchView } from './protocol'

/** How long a falling piece stays on a row. */
export const FRAME_MS = 40

/** The frames a line just made takes to blink: lit for half, out for half, then lit for good. */
const BLINK = 8

/** A piece on its way down: the cell it will rest on, the row it has reached, the row it rests on. */
type Fall = { to: number; row: number; rest: number }

/** What the drawing keeps from one view to the next. */
export type Motion = {
  /** A character a cell of the last view, `#` where a piece stood. Null before the first view. */
  held: string | null
  /** Whether the last view showed a line made. */
  wasLined: boolean
  falls: Fall[]
  /** The frames left of a blink; none while nothing blinks. */
  blink: number
}

export const STILL: Motion = { held: null, wasLined: false, falls: [], blink: 0 }

const countOf = (held: string) => held.split('#').length - 1

/**
 * What a view sets in motion, after the one before it. It answers the motion
 * it was given where the view adds nothing, so that a drawing can tell.
 */
export function follow(motion: Motion, view: MatchView, isStill: boolean): Motion {
  const { cells, cols, upright } = view.board
  const held = cells.map(cell => (cell.glyph === '' ? '.' : '#')).join('')
  const isLined = cells.some(cell => cell.highlight)
  const before = motion.held

  if (held === before && isLined === motion.wasLined) {
    return motion
  }
  // The first view of a board is a position to show, not a move to play
  // back, and so is a board of another size: that is another game.
  if (!upright || isStill || before === null || before.length !== held.length) {
    return { held, wasLined: isLined, falls: [], blink: 0 }
  }

  // Fewer pieces than before is a new game: whatever stands on it has just
  // arrived. A piece that rests on the top row has nowhere to fall from.
  const from = countOf(held) < countOf(before) ? '' : before
  const arrived = [...held].flatMap((mark, to) =>
    mark === '#' && from[to] !== '#' && to >= cols ? [{ to, row: 0, rest: Math.floor(to / cols) }] : [],
  )

  return {
    held,
    wasLined: isLined,
    // A piece still on its way goes on, unless its cell has been cleared.
    falls: [...motion.falls.filter(fall => held[fall.to] === '#'), ...arrived],
    blink: isLined && !motion.wasLined ? BLINK : isLined ? motion.blink : 0,
  }
}

/** The motion a frame later. It answers the motion it was given when nothing is moving. */
export function step(motion: Motion): Motion {
  if (motion.falls.length > 0) {
    const falls = motion.falls
      .map(fall => ({ ...fall, row: fall.row + 1 }))
      .filter(fall => fall.row < fall.rest)

    return { ...motion, falls }
  }

  return motion.blink > 0 ? { ...motion, blink: motion.blink - 1 } : motion
}

/** The view as it stands at this moment of its motion: what to draw. */
export function inMotion(view: MatchView, motion: Motion): MatchView {
  const hasLanded = motion.falls.length === 0
  // A line is lit once the piece that made it is down: lit, out, then lit.
  const isLit = hasLanded && (motion.blink === 0 || motion.blink > BLINK / 2)

  if (hasLanded && isLit) {
    return view
  }

  const { cols } = view.board
  const cells = view.board.cells.map(cell => (isLit ? cell : { ...cell, highlight: false }))

  for (const fall of motion.falls) {
    const reached = fall.row * cols + (fall.to % cols)
    const piece = cells[fall.to]
    const passed = cells[reached]

    // The piece shows on the cell it is passing, and its own is still free.
    // A press means what it meant: only what is drawn moves.
    if (piece !== undefined && passed !== undefined) {
      cells[reached] = { ...passed, glyph: piece.glyph, tone: piece.tone, dim: piece.dim }
      cells[fall.to] = { ...piece, glyph: '', tone: null }
    }
  }

  return { ...view, board: { ...view.board, cells } }
}
