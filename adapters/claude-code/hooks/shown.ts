// Putting the bot's board up, where both the wiring (`register.tsx`) and the
// room (`room.ts`) can reach it: a room that ends may hand the board back to
// the bot.
//
// Function declarations throughout: Claude Code follows `$` out of the hooks
// module only into those.

import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { gameIn, openGame, rearm } from './session'

// Whether the board was opened to stay. `register.tsx` names the same value
// and says what it means there: Claude Code has each file name the state it
// reads and writes, so that it can be listed, and does not follow an atom
// from one file into another.
const isOpenedByHand = atom({ plugin: 'brbbit', key: 'isOpenedByHand' } as const, false)

/** Makes sure there is a game to show: the one in progress, or a new one. */
export async function readyGame($: EngineInterface) {
  const now = await gameIn($)

  if (now === null || now.view.isOver) {
    await openGame($)
  } else {
    await rearm($)
  }
}

/** Puts the bot's board up, to stay as one opened with `/brb` does. */
export async function showBot($: EngineInterface) {
  await readyGame($)
  await update($, isOpenedByHand, () => true)
}
