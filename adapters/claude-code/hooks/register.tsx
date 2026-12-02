// BRBbit for Claude Code: a small board in the band directly above the
// prompt, for the time Claude spends working.
//
// This file is the wiring to Claude Code and nothing else: when the board
// shows, which command opens it, and which of two drawings puts it on screen.
// What a game is, how it is played and what follows a move are the engine's
// (`./engine.ts` loads it, `./session.ts` talks to it), so a new game needs
// no change here.
//
// Why the band: it is the one place by the prompt that takes input. The
// status line under the prompt draws but takes neither keys nor clicks, and
// the room to the right of the prompt takes clicks alone.
//
// The board opens by itself a few seconds into a turn and steps aside when
// Claude hands the turn back, the game keeping its place. `/brb` opens and
// closes it by hand, at once even while a turn runs, and `/brb off` stops it
// opening by itself.
//
// The mod is never handed a prompt, an answer or a tool call. To know that
// Claude is working it hears `session.state`, which says busy, waiting or
// idle and nothing else, and reads the band's own `isWorking`. The events
// that carry the conversation (`turn.*`, `prompt.*`, `tool.*` and the like)
// are named under `never` in `../capabilities.json`, and the check fails if
// the mod hears one: a mod that may one day reach the network, to play
// against someone, should have nothing to tell.
//
// On a terminal and in the desktop app `./board.tsx` draws the board and
// hears the pointer; where a surface has no such module, or the band is too
// narrow, `./buttons.tsx` draws it with Buttons. Nothing has a hotkey, so a
// digit that starts a prompt never plays a move.

import { atom, read, update } from 'claude-code'
import type { CommandRunInput, EngineInterface, Register, Timer } from 'claude-code'

import { drawButtons } from './buttons'
import { ask } from './engine'
import { sizeOf } from './layout'
import {
  chooseOption,
  forgetMoves,
  gameIn,
  movesPlayed,
  openGame,
  pressCell,
  rearm,
} from './session'

/**
 * How long Claude must have been busy before the board opens by itself: a
 * quick answer should not make it flash in and out.
 */
const AUTO_DELAY_MS = 3000

// The board shows for either of two reasons: it was opened by hand, or Claude
// has been busy long enough and a turn is running.
const isOpenedByHand = atom({ plugin: 'brbbit', key: 'isOpenedByHand' } as const, false)
const isBusyLongEnough = atom({ plugin: 'brbbit', key: 'isBusyLongEnough' } as const, false)
/** Whether the board opens by itself at all; `/brb on` and `off` set it. */
const isAuto = atom({ plugin: 'brbbit', key: 'isAuto' } as const, true)

// Module variables: a hot reload starts them over, and Claude Code then says
// again what the session is doing, which sets them right.
let isIdle = true
/** The wait before the board may open by itself. */
let opening: Timer | undefined
/**
 * Whether a turn was running when the band was last drawn: the band is told,
 * and nothing else here is.
 */
let isTurnRunning = false

/** Makes sure there is a game to show: the one in progress, or a new one. */
const readyGame = async ($: EngineInterface) => {
  const now = await gameIn($)

  if (now === null || now.view.isOver) {
    await openGame($)
  } else {
    await rearm($)
  }
}

const openIfStillBusy = async ($: EngineInterface) => {
  opening = undefined
  if (!isIdle && (await read($, isAuto))) {
    await readyGame($)
    await update($, isBusyLongEnough, () => true)
  }
}

/**
 * Whether the board is on screen, given whether a turn is running: opened by
 * hand it always is; opened by Claude being at work, only during a turn. With
 * nothing but a background agent at work, the prompt is the person's again.
 */
const isOnScreen = async ($: EngineInterface, isWorking: boolean) =>
  (await read($, isOpenedByHand)) ||
  (isWorking && (await read($, isAuto)) && (await read($, isBusyLongEnough)))

/** Takes the board off the screen, whichever way it came to be there. */
const close = async ($: EngineInterface) => {
  await update($, isOpenedByHand, () => false)
  await update($, isBusyLongEnough, () => false)
}

/** `/brb` and its alias: opens or closes the board, or sets whether it opens by itself. */
const runCommand = async ($: EngineInterface, e: CommandRunInput) => {
  const asked = e.args.trim()
  const say = (text: string) => ({ text, isTextDisplayOnly: true as const })

  if (asked === 'on' || asked === 'off') {
    await update($, isAuto, () => asked === 'on')
    await $.store.set('auto', asked === 'on')
    if (asked === 'off') {
      await close($)
    }

    return say(
      asked === 'on'
        ? 'BRBbit opens while Claude works and steps aside when Claude is done.'
        : 'BRBbit no longer opens by itself. /brb opens it; /brb on brings that back.',
    )
  }

  if (await isOnScreen($, isTurnRunning)) {
    await close($)

    return say('BRBbit is closed.')
  }

  // Opened by hand, it is a new game.
  await openGame($)
  await update($, isOpenedByHand, () => true)

  return say(
    (await read($, isAuto))
      ? 'Click a cell to play. /brb closes it; /brb off stops it opening by itself.'
      : 'Click a cell to play. /brb closes it.',
  )
}

/**
 * Does what `./board.tsx` says was pressed: `cell:4`, or `set:level:hard`.
 * What it posts is input, not fact: a cell is played only if the stored view
 * puts an action on it, and the engine refuses a setting or an option it does
 * not have.
 */
const act = async ($: EngineInterface, id: string) => {
  const [kind, first, second] = id.split(':')

  if (kind === 'cell' && first !== undefined) {
    await pressCell($, Number(first))
  } else if (kind === 'set' && first !== undefined && second !== undefined) {
    await chooseOption($, first, second)
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'brb',
      aliases: ['brbbit'],
      description: 'A quick game above the prompt while Claude works: open or close it',
      argumentHint: '[on|off]',
      // Typed while Claude works, it runs at once: that is when the game is for.
      immediate: true,
    })

    const auto = await $.store.get('auto').catch(() => undefined)
    if (typeof auto === 'boolean') {
      await update($, isAuto, () => auto)
    }

    // Load the engine now, so the board is ready the moment a turn calls for
    // it. A session that cannot load it still starts; opening the board then
    // fails where it is asked for.
    await ask($, { op: 'games' }).catch(() => undefined)
    await rearm($)

    return next(e)
  })

  // Typed as its alias `/brbbit`, it is still heard under its name.
  on('command.run', { command: 'brb' }, ($, e) => runCommand($, e))

  on('ui.message', async ($, e, next) => {
    const pressed =
      typeof e.data === 'object' && e.data !== null ? (e.data as { press?: unknown }).press : null

    if (typeof pressed === 'string') {
      await act($, pressed)
    }

    return next(e)
  })

  // What the session is doing, and nothing of what is said in it.
  on('session.state', async ($, e, next) => {
    const wasIdle = isIdle
    isIdle = e.status === 'idle'

    if (isIdle) {
      opening?.cancel()
      opening = undefined

      // Claude has handed everything back: the board steps aside, the game
      // stays. That is worth a word only to someone who was in the middle of
      // one.
      if (await read($, isAuto)) {
        // Whether the turn was still running a moment ago is not asked: the
        // band may have heard of its end before this hook did.
        const wasUp = await isOnScreen($, true)
        const now = await gameIn($)

        await close($)
        if (wasUp && movesPlayed() > 0 && now !== null && !now.view.isOver) {
          $.ui.toast('Claude is done. Your game keeps its place.')
        }
      } else {
        await update($, isBusyLongEnough, () => false)
      }
    } else {
      if (wasIdle) {
        forgetMoves()
      }
      // Busy, and not counting already: start the wait.
      const isCounting = opening !== undefined || (await read($, isBusyLongEnough))
      if (e.status === 'busy' && !isCounting && (await read($, isAuto))) {
        opening = $.clock.after(AUTO_DELAY_MS, () => {
          void openIfStillBusy($).catch(() => undefined)
        })
      }
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await gameIn($)
    isTurnRunning = e.props.isWorking

    // A survey has the band while it asks; the game waits behind it.
    if (e.props.hasSurvey || now === null || !(await isOnScreen($, isTurnRunning))) {
      return next(e)
    }

    // Where the surface lets the mod draw the board itself, and there is
    // room, it does: the pointer then shows the mark it would place, not an
    // inverted bar.
    if (e.surface === 'terminal' || e.surface === 'desktop') {
      const { columns, rows } = sizeOf(now.view)

      if (e.props.bodyColumns >= columns) {
        const { Client } = $.ui.resolve(e)

        return (
          <Client key="board" module="./board.tsx" props={now.view} width={columns} height={rows} />
        )
      }
    }

    return drawButtons($, e, now.view)
  })
}
