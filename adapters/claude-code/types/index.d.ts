// What this mod keeps in the session's state. The engine's match and profile
// are opaque here: the mod stores them and hands them back.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

/** What the engine last answered about the game in progress. */
export type Stored = {
  /** The match, to hand back with the next request. */
  match: Json
  /** What to draw (`hooks/protocol.ts` has its shape). */
  view: Json
  /** What the engine asked the mod to arrange, kept so that a reload can arrange it again. */
  effects: Json
}

declare module 'claude-code' {
  interface PluginState {
    brbbit: {
      session: Shaped<Stored | null>
      /** The person's preferences and score, as the engine keeps them; null until first handed one. */
      profile: Json
      /** Whether the board shows above the prompt. */
      isShown: boolean
      /** Whether it opens by itself while Claude works; `/brb on` and `off` set it. */
      isAuto: boolean
    }
  }
}
