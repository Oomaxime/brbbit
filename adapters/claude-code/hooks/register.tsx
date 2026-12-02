// BRBbit for Claude Code: a small board in the band directly above the
// prompt, for the time Claude spends working.
//
// This file is the wiring to Claude Code and nothing else: when the board
// shows, what opens it, and which drawing puts it on screen. What a game is,
// how it is played and what follows a move are the engine's (`./engine.ts`
// loads it, `./session.ts` talks to it), so a new game needs no change here.
//
// Nothing opens by itself. While Claude works, one compact line in the band
// offers a game: a button drawn as Claude Code draws its own, `[ … play ]`,
// holding BRBbit's frog as Claude Code's header holds its own mark. It comes
// with the turn and goes with it, as the spinner does, so the prompt moves
// once and not twice. Pressed, it gives its place to the board.
//
// The board is for that turn: it steps aside when Claude hands the turn back,
// the game keeping its place, and the button brings it back at the next.
// `/brb` opens a new game and closes the board, at once even while a turn
// runs, and `/brb off` takes the button away.
//
// Why the band: it is the one place by the prompt that takes keys. The room
// beside the prompt takes clicks alone, and the status line under it takes
// nothing.
//
// The mod is never handed a prompt, an answer or a tool call. To know that
// Claude is working it hears `session.state`, which says busy, waiting or
// idle and nothing else, and reads `isWorking`, which each drawing is told.
// The events that carry the conversation (`turn.*`, `prompt.*`, `tool.*` and
// the like) are named under `never` in `../capabilities.json`, and the check
// fails if the mod hears one: a mod that may one day reach the network, to
// play against someone, should have nothing to tell.
//
// On a terminal and in the desktop app the mod draws the button and the board
// itself (`./play.tsx`, `./board.tsx`) and hears the pointer; where a surface
// has no such module, or the band is too narrow, they are Buttons
// (`./buttons.tsx` for the board). Nothing has a hotkey, so a digit that
// starts a prompt never plays a move.

import { atom, read, update } from 'claude-code'
import type { CommandRunInput, EngineInterface, Register } from 'claude-code'

import { drawButtons } from './buttons'
import { ask } from './engine'
import { sizeOf } from './layout'
import { EYE, FROG, PLAY_COLUMNS, SKIN, WORD, partsOf } from './offer'
import {
  chooseOption,
  forgetMoves,
  gameIn,
  movesPlayed,
  openGame,
  pressCell,
  rearm,
} from './session'

// The board shows for either of two reasons: it was opened to stay, or it was
// opened for the turn that is running.
const isOpenedByHand = atom({ plugin: 'brbbit', key: 'isOpenedByHand' } as const, false)
const isOpenForTurn = atom({ plugin: 'brbbit', key: 'isOpenForTurn' } as const, false)
/** Whether the game is offered at all; `/brb on` and `off` set it. */
const isOffered = atom({ plugin: 'brbbit', key: 'isAuto' } as const, true)

// Module variables: a hot reload starts them over, and Claude Code then says
// again what the session is doing, which sets them right.
let isIdle = true
/**
 * Whether a turn was running when the mod last drew something: each drawing
 * is told, and nothing else here is.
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

/**
 * Whether the board is on screen, given whether a turn is running: opened to
 * stay it always is; opened for a turn, only while one runs. With nothing but
 * a background agent at work, the prompt is the person's again.
 */
const isOnScreen = async ($: EngineInterface, isWorking: boolean) =>
  (await read($, isOpenedByHand)) || (isWorking && (await read($, isOpenForTurn)))

/** Takes the board off the screen, whichever way it came to be there. */
const close = async ($: EngineInterface) => {
  await update($, isOpenedByHand, () => false)
  await update($, isOpenForTurn, () => false)
}

/** The button: brings the game back where it was left, or starts one. */
const openFromButton = async ($: EngineInterface) => {
  await readyGame($)
  // Pressed while Claude works, the board is for that turn. Pressed as the
  // turn ended, it stays, as one opened with `/brb` does.
  if (isTurnRunning) {
    await update($, isOpenForTurn, () => true)
  } else {
    await update($, isOpenedByHand, () => true)
  }
}

/** `/brb` and its alias: opens or closes the board, or sets whether the game is offered. */
const runCommand = async ($: EngineInterface, e: CommandRunInput) => {
  const asked = e.args.trim()
  const say = (text: string) => ({ text, isTextDisplayOnly: true as const })

  if (asked === 'on' || asked === 'off') {
    await update($, isOffered, () => asked === 'on')
    await $.store.set('auto', asked === 'on')
    if (asked === 'off') {
      await close($)
    }

    return say(
      asked === 'on'
        ? 'BRBbit offers a game while Claude works, and the board steps aside when Claude is done.'
        : 'BRBbit no longer offers a game. /brb opens one; /brb on brings the button back.',
    )
  }

  if (await isOnScreen($, isTurnRunning)) {
    await close($)

    return say('BRBbit is closed.')
  }

  // Opened with the command, it is a new game.
  await openGame($)
  await update($, isOpenedByHand, () => true)

  return say(
    (await read($, isOffered))
      ? 'Click a cell to play. /brb closes it; /brb off takes the play button away.'
      : 'Click a cell to play. /brb closes it.',
  )
}

/**
 * Does what a drawing says was pressed: `play` on the button, `cell:4` or
 * `set:level:hard` on the board. What a drawing posts is input, not fact: a
 * cell is played only if the stored view puts an action on it, and the engine
 * refuses a setting or an option it does not have.
 */
const act = async ($: EngineInterface, id: string) => {
  const [kind, first, second] = id.split(':')

  if (id === 'play') {
    await openFromButton($)
  } else if (kind === 'cell' && first !== undefined) {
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

    const kept = await $.store.get('auto').catch(() => undefined)
    if (typeof kept === 'boolean') {
      await update($, isOffered, () => kept)
    }

    // Load the engine now, so the board is ready the moment it is asked for.
    // A session that cannot load it still starts; opening the board then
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

    if (!isIdle) {
      if (wasIdle) {
        forgetMoves()
      }
    } else if (await read($, isOffered)) {
      // Claude has handed everything back: the board steps aside, the game
      // stays. That is worth a word only to someone who was in the middle of
      // one. With the button taken away, the board is the person's to close.
      //
      // Whether the turn was still running a moment ago is not asked: the
      // band may have heard of its end before this hook did.
      const wasUp = await isOnScreen($, true)
      const now = await gameIn($)

      await close($)
      if (wasUp && movesPlayed() > 0 && now !== null && !now.view.isOver) {
        $.ui.toast('Claude is done. Your game keeps its place.')
      }
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await gameIn($)
    isTurnRunning = e.props.isWorking

    // A survey has the band while it asks; the game waits behind it.
    if (e.props.hasSurvey) {
      return next(e)
    }

    if (now === null || !(await isOnScreen($, isTurnRunning))) {
      // No board. While a turn runs, the button has the board's place.
      if (!isTurnRunning || !(await read($, isOffered))) {
        return next(e)
      }

      // Drawn by the mod where it can be, the frog blinks.
      const canDraw = e.surface === 'terminal' || e.surface === 'desktop'
      if (canDraw && e.props.bodyColumns >= PLAY_COLUMNS) {
        const { Client } = $.ui.resolve(e)

        return <Client key="play" module="./play.tsx" props={null} width={PLAY_COLUMNS} height={1} />
      }

      // Elsewhere it is Claude Code's own button, drawn as the surface
      // draws one: between brackets in a terminal.
      const { Button, Text } = $.ui.resolve(e)
      const [left, head, right] = partsOf(FROG)

      return (
        <Button key="play" label="Play a game" onPress={() => openFromButton($)}>
          <Text color={SKIN} backgroundColor={EYE}>
            {left}
          </Text>
          <Text color={SKIN}>{head}</Text>
          <Text color={SKIN} backgroundColor={EYE}>
            {right}
          </Text>
          {` ${WORD}`}
        </Button>
      )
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
