// What the engine answers, as crates/brbbit-core defines it (`game.rs` for the
// board, `session.rs` for the rest). Written by hand: when one of those types
// changes, change it here too.

import type { Json } from '../types'

export type Ghost = {
  glyph: string
  tone: number
  /**
   * The cell it would stand on, by its place in the board's cells: the one
   * pressed, or another where a piece does not stay where it is put, as a
   * disc dropped in a column falls to the lowest free cell.
   */
  at: number
}

export type Cell = {
  /** What stands on the cell; empty for nothing. */
  glyph: string
  /** A color slot: the seat of the player who holds the cell. */
  tone: number | null
  /** About to leave the board. */
  dim: boolean
  /** Part of a winning line. */
  highlight: boolean
  /** What pressing the cell sends back; null while a press would do nothing. */
  action: Json
  /** What a press would place, to hint at while the cell is aimed at. */
  ghost: Ghost | null
}

export type Board = {
  rows: number
  cols: number
  /**
   * Whether the board stands upright, as a rack does: a piece put in a column
   * falls to its lowest free cell.
   */
  upright: boolean
  cells: Cell[]
}

export type Choice = { id: string; word: string; isChosen: boolean }

/** One thing a person can set, and its options. */
export type Setting = { id: string; options: Choice[] }

export type Message = { text: string; isStrong: boolean }

export type MatchView = {
  /** Which game the board is of, by its id. */
  game: string
  board: Board
  settings: Setting[]
  message: Message | null
  isOver: boolean
}

/**
 * Something only the mod can do for a match: wait, then hand it back. The mod
 * reads how long to wait and nothing else; what it is for is the engine's.
 */
export type Effect = { kind: string; afterMs: number }

/** The engine's match: opaque but for the count of its changes. */
export type Match = { [key: string]: Json; revision: number }

export type Step = {
  match: Match
  view: MatchView
  profile: Json
  /** Everything the match is waiting for. */
  effects: Effect[]
}
