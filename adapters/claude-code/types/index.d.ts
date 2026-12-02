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

declare module 'claude-code' {
  interface PluginState {
    brbbit: {
      session: Shaped<Stored | null>
      /** Whether the board was opened with `/brb`, and so shows until closed. */
      isOpenedByHand: boolean
      /** Whether Claude has been busy long enough for the board to open by itself. */
      isBusyLongEnough: boolean
      /** Whether it opens by itself at all; `/brb on` and `off` set it. */
      isAuto: boolean
    }
  }
}
