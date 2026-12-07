// Whether Claude is at work, as far as the mod can tell.
//
// All it hears of the session is `session.state`: busy, waiting or idle. A
// turn begins when the session turns busy, and is over when it is idle again.
// Two things look like that and are no turn:
//
// - Claude Code is busy for as long as a command runs, the mod's own
//   included. `/brb` typed while Claude rests makes the session busy for a
//   few tens of milliseconds, and each drawing is told meanwhile that a turn
//   is running. Taken for a turn, its end would close the board the command
//   has just opened.
// - A dialog (`/model`, a question to the person) is `waiting`, then idle,
//   and nothing ran.
//
// What the mod does when Claude starts and stops is in `register.tsx`. This
// only says when that is.

import type { EngineInterface } from 'claude-code'

/**
 * How long after a command of the mod's has returned a session that turns
 * busy is still busy with it. Claude Code says so some ten milliseconds after
 * the command has started, which a quick command can beat, and says idle
 * some forty after it has returned. Nobody types a prompt in the time left.
 */
const OWN_MS = 250

// Module variables: a hot reload starts them over, and Claude Code then says
// again what the session is doing, which sets them right.
let isOn = false
/** The session is busy with a command of the mod's, and with nothing else. */
let isOwn = false
/** Commands of the mod's that have not returned, typed while Claude rested. */
let running = 0
/** When the last of them returned, until the session has been idle since. */
let endedAt: number | null = null

/**
 * A command of the mod's has started. It answers whether Claude was at rest:
 * typed during a turn, a command changes nothing to what the session is
 * doing, and has nothing to say here.
 */
export function commandBegins() {
  const isAtRest = !isOn
  running += isAtRest ? 1 : 0

  return isAtRest
}

/** It has returned: `wasAtRest` is what `commandBegins` answered for it. */
export async function commandEnds($: EngineInterface, wasAtRest: boolean) {
  if (wasAtRest) {
    running -= 1
    endedAt = await $.clock.now()
  }
}

/** Whether a session that is busy now is busy with a command of the mod's. */
async function isCommands($: EngineInterface) {
  return running > 0 || (endedAt !== null && (await $.clock.now()) - endedAt < OWN_MS)
}

/** What a change of the session's state means: a turn began, one ended, or nothing did. */
export async function heard(
  $: EngineInterface,
  status: 'busy' | 'waiting' | 'idle',
): Promise<'began' | 'ended' | null> {
  if (status === 'busy') {
    // A turn that waited on the person and goes on is the same turn.
    if (isOn || isOwn) {
      return null
    }
    if (await isCommands($)) {
      isOwn = true

      return null
    }
    isOn = true

    return 'began'
  }
  if (status === 'idle') {
    const wasOn = isOn
    isOn = false
    isOwn = false
    // Whatever a command had made the session busy with is over.
    endedAt = null

    return wasOn ? 'ended' : null
  }

  // Waiting: a turn that waits is still running, and a dialog opened while
  // Claude rests starts none.
  return null
}

/**
 * Whether a turn is running, from what a drawing was told (`isWorking`). It
 * is told so while a command runs too, which is no turn unless one was
 * running already.
 */
export async function isRunning($: EngineInterface, isWorking: boolean) {
  return isWorking && (isOn || !(isOwn || (await isCommands($))))
}
