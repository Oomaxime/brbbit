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
  shape: 'session-1',
})
const profile = atom({ plugin: 'brbbit', key: 'profile' } as const, null)

// Cells the person pressed since `forgetMoves`. A module variable: a reload
// starts the count over.
let moves = 0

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
 * Asks the engine what follows, stores its answer and arranges what it asks
 * for. `from` is the game the request is about: if the game has moved on by
 * the time the engine answers, the answer is dropped.
 */
async function request($: EngineInterface, body: { [key: string]: Json }, from: Game | null) {
  const before = await read($, profile)
  const step = await ask<Step>($, { ...body, profile: before, seed: seed() })
  const landed = { is: false }

  await update($, session, now => {
    const current = now as unknown as Game | null
    landed.is = (current?.match.revision ?? null) === (from?.match.revision ?? null)

    return landed.is
      ? ({ match: step.match, view: step.view, effects: step.effects } as unknown as Stored)
      : now
  })
  if (!landed.is) {
    return false
  }

  // The profile holds what outlives the session: write it where it changed.
  if (JSON.stringify(step.profile) !== JSON.stringify(before)) {
    await update($, profile, () => step.profile)
    await $.store.set('profile', step.profile)
  }
  arrange($, step.match, step.effects)

  return true
}

/** Waits as the engine asked, then asks it again, unless the game has moved on. */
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
  await request(
    $,
    effect.kind === 'bot' ? { op: 'bot', match: now.match } : { op: 'open', last: now.match },
    now,
  )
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
 * After a start or a reload: brings back the profile kept from earlier
 * sessions, and the waiting that a reload lost.
 */
export async function resume($: EngineInterface) {
  const kept = await $.store.get('profile').catch(() => undefined)
  if (kept !== undefined) {
    await update($, profile, () => kept as Json)
  }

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
