// What this mod keeps in the session's state. The engine's match and profile
// are opaque here: the mod stores them and hands them back.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

/** What the engine last answered about the game in progress. */
export type Stored = {
  /** The match, to hand back with the next request. */
  match: Json
  /** What to draw (`hooks/protocol.ts` has its shape). */
  view: Json
  /** What the match is waiting for, kept so that it can be arranged again after a reload. */
  effects: Json
}

/** The seat this session holds in a room, where it plays against someone far away. */
export type Seated = {
  /** The server that keeps the room. */
  server: string
  /** The room's code. */
  code: string
  /** What lets this session, and no other, play for the seat. */
  key: string
  /** What the server last said of the room, as it came. */
  said: Json
  /** What to draw: the engine's reading of what the server said. */
  view: Json
}

declare module 'claude-code' {
  interface PluginState {
    brbbit: {
      session: Shaped<Stored | null>
      room: Shaped<Seated | null>
      /** Whether the game being played in the room is the last: Claude is done. */
      isLastGame: boolean
      /** Whether the board was opened to stay, as `/brb` opens it. */
      isOpenedByHand: boolean
      /** Whether the board was opened, with the button, for the turn that was running. */
      isOpenForTurn: boolean
      /** Whether the game is offered at all; `/brb on` and `off` set it. */
      isAuto: boolean
      /** Whether the button was asked for with `/brb play`, and not yet pressed. */
      isPlayAsked: boolean
    }
  }
}
