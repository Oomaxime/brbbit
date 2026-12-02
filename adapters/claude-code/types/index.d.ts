// What the engine (crates/brbbit-core) answers, and what this mod keeps in
// the session's state. The engine's state is opaque here: the mod stores it
// and hands it back, and only ever reads the view.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export type Level = 'easy' | 'medium' | 'hard'

/** Against the built-in opponent, or two people sharing the keyboard. */
export type Mode = 'bot' | 'local'

export type Cell = {
  glyph: string
  /** A color slot: the seat of the player who holds the cell. */
  tone: number | null
  /** About to leave the board. */
  dim: boolean
  /** Part of the winning line. */
  highlight: boolean
  /** What pressing the cell sends to the engine; null where a press does nothing. */
  action: Json
  /** The mark a press would place, to hint at under the pointer. */
  ghost: { glyph: string; tone: number } | null
}

export type Status =
  | { kind: 'playing'; toMove: number }
  | { kind: 'won'; winner: number }
  | { kind: 'draw' }

export type View = {
  status: Status
  /** Moves played so far. */
  turn: number
  board: { rows: number; cols: number; cells: Cell[] }
  caption: string
}

export type Match = {
  /** Tells one game from the next, so a move computed for one never lands on another. */
  id: number
  game: string
  state: Json
  view: View
  mode: Mode
  level: Level
  /** The seat that moved first, so that the next game starts with the other. */
  first: number
  isBotThinking: boolean
}

/** Games against the bot, kept across sessions. */
export type Tally = { wins: number; losses: number }

/** What `hooks/board.tsx` draws: the board, and the settings beside it. */
export type BoardProps = {
  cols: number
  cells: {
    glyph: string
    tone: number | null
    isDim: boolean
    isLit: boolean
    canPress: boolean
    ghost: { glyph: string; tone: number } | null
  }[]
  /** Rows of options, one row a setting. */
  settings: { id: string; word: string; isChosen: boolean }[][]
  message: string | null
  isOver: boolean
}

declare module 'claude-code' {
  interface PluginState {
    brbbit: {
      match: Shaped<Match | null>
      tally: Tally
      /** Whether the board shows above the prompt. */
      isShown: boolean
      /** Whether it opens by itself while Claude works; `/brb on` and `off` set it. */
      isAuto: boolean
    }
  }
}
