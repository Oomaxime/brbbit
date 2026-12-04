// The mod's side of a match.
//
// The engine decides everything about a game: whose move it is, what the bot
// plays, who opens the next one (crates/brbbit-core/src/session.rs). But it
// keeps nothing and cannot wait. So this file does only that: it stores what
// the engine answers, hands it back with the next request, and does the
// waiting the engine asks for.
//
// Function declarations throughout: Claude Code follows `$` out of the hooks
// module only into those.

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Json, Stored } from '../types'
import { ask } from './engine'
import type { Effect, Match, MatchView, Step } from './protocol'

/** The game in progress: what the engine last answered about it. */
export type Game = { match: Match; view: MatchView; effects: Effect[] }

// Change the tag when what is stored changes shape: it declines what an
// earlier version stored, which outlives a reload.
const session = atom({ plugin: 'brbbit', key: 'session' } as const, null, {
  shape: 'session-2',
})

// Cells the person pressed since `forgetMoves`. A module variable: a reload
// starts the count over.
let moves = 0

// Whether the mod can reach a game server. The engine is told with every
// request, and offers a game against someone far away only where it can.
let canGoOnline = false

export function setOnline(can: boolean) {
  canGoOnline = can
}

function seed() {
  return Math.floor(Math.random() * 0x1_0000_0000)
}

/**
 * The game in progress, or null before the first one. Read while a hook
 * draws, it subscribes the drawing: the board redraws when the game changes.
 */
export async function gameIn($: EngineInterface): Promise<Game | null> {
  return (await read($, session)) as unknown as Game | null
}

/**
 * The engine's profile, which outlives the session: how the person likes to
 * play, and their score. It lives in Claude Code's store, which every session
 * shares, so it is read afresh for each request and never cached.
 */
async function profileKept($: EngineInterface) {
  const kept = await $.store.get('profile', { isVersioned: true }).catch(() => undefined)

  return { value: (kept?.value ?? null) as Json, version: kept?.version ?? 0 }
}

/**
 * Asks the engine what follows, stores its answer and arranges what it asks
 * for. `from` is the game the request is about: if the game has moved on by
 * the time the engine answers, the answer is dropped.
 */
async function request($: EngineInterface, body: { [key: string]: Json }, from: Game | null) {
  const kept = await profileKept($)
  const step = await ask<Step>($, {
    ...body,
    profile: kept.value,
    seed: seed(),
    online: canGoOnline,
  })
  const landed = { is: false }

  await update($, session, now => {
    const current = now as unknown as Game | null
    landed.is = (current?.match.revision ?? null) === (from?.match.revision ?? null)

    return landed.is
      ? ({ match: step.match, view: step.view, effects: step.effects } as unknown as Stored)
      : now
  })
  if (!landed.is) {
    return
  }

  // The waiting comes first: whatever else fails, the game goes on. An answer
  // that left the match as it was has nothing new to wait for.
  if (step.match.revision !== from?.match.revision) {
    arrange($, step.match, step.effects)
  }

  // Then the profile, where it changed and no other session wrote one in the
  // meantime. A write that is refused costs a preference or a point, never
  // the game.
  if (JSON.stringify(step.profile) !== JSON.stringify(kept.value)) {
    await $.store.set('profile', step.profile, { ifVersion: kept.version }).catch(() => undefined)
  }
}

/**
 * Waits as the engine asked, then hands each effect back to it, unless the
 * match has moved on. What an effect means is the engine's business.
 */
function arrange($: EngineInterface, match: Match, effects: Effect[]) {
  for (const effect of effects) {
    $.clock.after(effect.afterMs, () => {
      void follow($, effect, match.revision).catch(() => undefined)
    })
  }
}

async function follow($: EngineInterface, effect: Effect, revision: number) {
  const now = await gameIn($)

  if (now === null || now.match.revision !== revision) {
    return
  }
  await request($, { op: 'wake', match: now.match, effect }, now)
}

/** A new game, after the one in progress if there is one. */
export async function openGame($: EngineInterface) {
  const last = await gameIn($)

  await request($, { op: 'open', last: last?.match ?? null }, last)
}

/** Plays the cell of this index, where the view says a press plays it. */
export async function pressCell($: EngineInterface, index: number) {
  const now = await gameIn($)
  const action = now?.view.board.cells[index]?.action

  if (now === null || action === undefined || action === null) {
    return
  }
  moves += 1
  // The engine refuses a move the board no longer allows: nothing to do.
  await request($, { op: 'press', match: now.match, action }, now).catch(() => undefined)
}

/** Chooses an option of a setting, both named as the view names them. */
export async function chooseOption($: EngineInterface, setting: string, option: string) {
  const now = await gameIn($)

  if (now === null) {
    return
  }
  await request($, { op: 'choose', match: now.match, setting, option }, now).catch(
    () => undefined,
  )
}

/**
 * Arranges again what the game in progress is waiting for. A start or a
 * reload loses every wait, and one can be lost otherwise; so this runs at
 * each start and each time the board comes back on screen. A wait arranged
 * twice is harmless: whichever comes second finds the match has moved on.
 */
export async function rearm($: EngineInterface) {
  const now = await gameIn($)

  if (now !== null) {
    arrange($, now.match, now.effects)
  }
}

/** How many cells the person pressed since `forgetMoves`. */
export function movesPlayed() {
  return moves
}

export function forgetMoves() {
  moves = 0
}
