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
 * How far into a turn the board opens by itself: a quick answer should not
 * make it flash in and out.
 */
const AUTO_DELAY_MS = 3000

const isShown = atom({ plugin: 'brbbit', key: 'isShown' } as const, false)
const isAuto = atom({ plugin: 'brbbit', key: 'isAuto' } as const, true)

// Module variables: a hot reload starts them over, which costs one automatic
// opening at most. Whether Claude is working, and the timer that opens the
// board if it still is a few seconds on.
let isTurnRunning = false
let opening: Timer | undefined

/** Shows the board on the game in progress, or on a new one if there is none. */
const showBoard = async ($: EngineInterface) => {
  const now = await gameIn($)

  if (now === null || now.view.isOver) {
    await openGame($)
  } else {
    await rearm($)
  }
  await update($, isShown, () => true)
}

const openIfStillWorking = async ($: EngineInterface) => {
  if (isTurnRunning && (await read($, isAuto))) {
    await showBoard($)
  }
}

/** `/brb` and its alias: opens or closes the board, or sets whether it opens by itself. */
const runCommand = async ($: EngineInterface, e: CommandRunInput) => {
  const asked = e.args.trim()
  const say = (text: string) => ({ text, isTextDisplayOnly: true as const })

  if (asked === 'on' || asked === 'off') {
    await update($, isAuto, () => asked === 'on')
    await $.store.set('auto', asked === 'on')
    if (asked === 'off') {
      await update($, isShown, () => false)
    }

    return say(
      asked === 'on'
        ? 'BRBbit opens while Claude works and steps aside when Claude is done.'
        : 'BRBbit no longer opens by itself. /brb opens it; /brb on brings that back.',
    )
  }

  if (await read($, isShown)) {
    await update($, isShown, () => false)

    return say('BRBbit is closed.')
  }

  // Opened by hand, it is a new game.
  await openGame($)
  await update($, isShown, () => true)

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

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      forgetMoves()
      isTurnRunning = true
      opening?.cancel()
      opening = undefined

      if ((await read($, isAuto)) && !(await read($, isShown))) {
        opening = $.clock.after(AUTO_DELAY_MS, () => {
          void openIfStillWorking($).catch(() => undefined)
        })
      }
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      isTurnRunning = false
      opening?.cancel()
      opening = undefined

      // Claude hands the turn back: the board steps aside, the game stays.
      // That is worth a word only to someone who was in the middle of one.
      if ((await read($, isAuto)) && (await read($, isShown))) {
        const now = await gameIn($)

        await update($, isShown, () => false)
        if (movesPlayed() > 0 && now !== null && !now.view.isOver) {
          $.ui.toast('Claude is done. Your game keeps its place.')
        }
      }
      forgetMoves()
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await gameIn($)

    // A survey has the band while it asks; the game waits behind it.
    if (e.props.hasSurvey || now === null || !(await read($, isShown))) {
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
