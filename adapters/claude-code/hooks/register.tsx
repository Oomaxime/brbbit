// BRBbit for Claude Code: a small board in the band directly above the
// prompt, for the time Claude spends working.
//
// This file is the wiring to Claude Code and nothing else: when the board
// shows, what opens it, and which drawing puts it on screen. What a game is,
// how it is played and what follows a move are the engine's (`./engine.ts`
// loads it, `./session.ts` talks to it), so a new game needs no change here.
// Which game is played is the engine's too: it puts the games beside the
// board as one more line of words, and a click on one is a setting chosen,
// like the level.
//
// Nothing opens by itself. While Claude works, one compact line in the band
// offers a game: `[ play ]`, a button drawn as Claude Code draws its own and
// in the grey of its hints, so that it passes unnoticed by anyone but the
// person at the keyboard. It comes with the turn and goes with it, as the
// spinner does, so the prompt moves once and not twice. Pressed, it gives its
// place to the board.
//
// The board is for that turn: it steps aside when Claude hands the turn back,
// the game keeping its place. A game the person is in the middle of comes
// back by itself with the next turn; otherwise the button does, and brings
// the game back when pressed.
// `/brb` opens a new game and closes the board, at once even while a turn
// runs, and `/brb off` takes the button away. `/brb play` brings the button
// at once, for someone who wants it while Claude rests: it stays until it is
// pressed or the next turn is over.
//
// Why the band: it is the one place by the prompt that takes keys. The room
// beside the prompt takes clicks alone, and the status line under it takes
// nothing.
//
// A game against someone else is played in a room that a server keeps
// (`./room.ts`). The word `online` beside the board finds an opponent, anyone
// who pressed it too with the same game on their board; `/brb invite` opens a
// room for that game and says its code, and `/brb join` with the code takes
// the other seat. Someone is then at the
// other end of the board, so it does not step aside the moment Claude is
// done: the game being played goes on to its end, and the board steps aside
// then. `bot`, or `/brb`, gives the seat up at any time.
//
// The mod is never handed a prompt, an answer or a tool call. To know that
// Claude is working it hears `session.state`, which says busy, waiting or
// idle and nothing else, and reads `isWorking`, which each drawing is told.
// Neither is a turn by itself: a command makes the session busy too, and
// `./turn.ts` tells the two apart.
// The events that carry the conversation (`turn.*`, `prompt.*`, `tool.*` and
// the like) are named under `never` in `../capabilities.json`, and the check
// fails if the mod hears one: a mod that reaches the network, to play
// against someone, should have nothing to tell.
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
import { PLAY_COLUMNS, WORD } from './offer'
import { commandBegins, commandEnds, heard, isRunning } from './turn'
import {
  codeFrom,
  finishAfterThisGame,
  goOnPlaying,
  joinRoom,
  leaveRoom,
  meetOpponent,
  openRoom,
  pressInRoom,
  roomIn,
  SERVER,
  watchRoom,
} from './room'
import type { MatchView } from './protocol'
import type { Outcome } from './room'
import { readyGame, showBot } from './shown'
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
// opened for the turn that is running. A seat in a room is a third, and is
// the room's own to say (`./room.ts`).
const isOpenedByHand = atom({ plugin: 'brbbit', key: 'isOpenedByHand' } as const, false)
const isOpenForTurn = atom({ plugin: 'brbbit', key: 'isOpenForTurn' } as const, false)
/** Whether the game is offered at all; `/brb on` and `off` set it. */
const isOffered = atom({ plugin: 'brbbit', key: 'isAuto' } as const, true)
/**
 * Whether the button was asked for, with `/brb play`. It then shows whatever
 * Claude is doing, and whether or not the game is offered, until it is
 * pressed or Claude next hands the turn back: asked for, it is no more of a
 * fixture than the one that comes by itself.
 */
const isPlayAsked = atom({ plugin: 'brbbit', key: 'isPlayAsked' } as const, false)

/**
 * Whether a turn was running when the mod last drew something: each drawing
 * is told (`./turn.ts` says when that is to be believed). A module variable:
 * a hot reload starts it over, and the next drawing sets it right.
 */
let isTurnRunning = false
/**
 * Whether the board is on screen, given whether a turn is running: opened to
 * stay it always is; opened for a turn, only while one runs. With nothing but
 * a background agent at work, the prompt is the person's again. A seat in a
 * room keeps the board up for as long as it is held, and no longer: when the
 * room closes, the board goes with it.
 */
const isOnScreen = async ($: EngineInterface, isWorking: boolean) =>
  (await read($, isOpenedByHand)) ||
  (isWorking && (await read($, isOpenForTurn))) ||
  (await roomIn($)) !== null

/**
 * Whether the person is in the middle of this game: it is not over, and they
 * have played in it. Two pieces on the board are a move of each side. One
 * alone is theirs where no cell can be pressed, the bot being about to
 * answer; where one can, the bot opened and they have not played yet.
 */
const isUnderway = (view: MatchView) => {
  const pieces = view.board.cells.filter(cell => cell.glyph !== '').length
  const isTheirMove = view.board.cells.some(cell => cell.action !== null)

  return !view.isOver && (pieces >= 2 || (pieces === 1 && !isTheirMove))
}

/**
 * Takes the board off the screen, whichever way it came to be there. A seat
 * in a room is given up with it: nobody is left waiting for a move from a
 * board that is closed.
 */
const close = async ($: EngineInterface) => {
  await update($, isOpenedByHand, () => false)
  await update($, isOpenForTurn, () => false)
  await update($, isPlayAsked, () => false)
  await leaveRoom($)
}

/** What the person is told of how taking a seat went. */
const sayOf = (outcome: Outcome, code: string | null) => {
  if (outcome.ok) {
    return code === null
      ? `Room ${outcome.code} is open. Your friend types: /brb join ${outcome.code}`
      : `You are in room ${outcome.code}. /brb leaves it.`
  }
  if (outcome.why === 'missing') {
    return `There is no room ${code ?? ''}. Check the code with your friend.`
  }
  if (outcome.why === 'full') {
    return `Room ${code ?? ''} is full.`
  }

  if (outcome.why === 'already') {
    return 'A seat is already being taken. One moment.'
  }
  // One side is older than the other, and only the newer has the game.
  if (outcome.why === 'unknown') {
    return code === null
      ? 'The game server does not have this game yet.'
      : `Room ${code} is for a game this version of BRBbit does not have. Update BRBbit to play it.`
  }

  return outcome.why === 'busy'
    ? 'The game server is busy. Try again in a moment.'
    : 'The game server did not answer. Try again in a moment.'
}

/**
 * The game to play against someone else, by its id: the one on the bot's
 * board. Null before any board was opened, and the server then opens its
 * first game.
 */
const gameOnBoard = async ($: EngineInterface) => (await gameIn($))?.view.game ?? null

/** `/brb invite` and `/brb join`: a seat in a room, and the board with it. */
const playWithFriend = async ($: EngineInterface, typed: string | null) => {
  const code = typed === null ? null : codeFrom(typed)
  if (typed !== null && code === null) {
    return "A room's code is six letters and digits, like K7QF2M."
  }

  let outcome: Outcome
  if (code === null) {
    // The room is for the game the person plays: the one in progress, else
    // the one they last chose, which the engine knows and opens.
    await readyGame($).catch(() => undefined)
    outcome = await openRoom($, SERVER, await gameOnBoard($))
  } else {
    outcome = await joinRoom($, SERVER, code)
  }
  if (outcome.ok) {
    // The seat is what keeps the board up from here.
    await update($, isOpenForTurn, () => false)
    await update($, isOpenedByHand, () => false)
    await update($, isPlayAsked, () => false)
  }

  return sayOf(outcome, code)
}

/** The button: brings the game back where it was left, or starts one. */
const openFromButton = async ($: EngineInterface) => {
  await readyGame($)
  await update($, isPlayAsked, () => false)
  // Pressed while Claude works, the board is for that turn. Pressed as the
  // turn ended, it stays, as one opened with `/brb` does.
  if (isTurnRunning) {
    await update($, isOpenForTurn, () => true)
  } else {
    await update($, isOpenedByHand, () => true)
  }
}

/**
 * Claude has handed the turn back: what was there for the turn goes with it.
 */
const handBack = async ($: EngineInterface) => {
  // A button that was asked for goes with the turn, as the other does.
  await update($, isPlayAsked, () => false)

  if (!(await read($, isOffered))) {
    // With the button taken away, the board is the person's to close: one
    // opened to stay stays. One opened for the turn went with the turn,
    // and comes back with the next as it does below.
    const now = await gameIn($)
    await update($, isOpenForTurn, was => was && now !== null && isUnderway(now.view))
  } else if ((await roomIn($)) !== null) {
    // Claude has handed everything back, and someone is at the other end
    // of the board: the game is not cut short. It goes on to its end, and
    // the board steps aside then. From here the seat alone keeps the board
    // up, so that it goes when the seat is given up.
    await update($, isOpenedByHand, () => false)
    await update($, isOpenForTurn, () => false)
    await finishAfterThisGame($)
  } else {
    // Claude has handed everything back: the board steps aside, the game
    // stays. A game the person is in the middle of comes back by itself
    // with the next turn: it stays open for the turn, and there is none
    // for now. Any other waits behind the button, as a board nobody has
    // touched does, and one the person closed.
    //
    // Whether the turn was still running a moment ago is not asked: the
    // band may have heard of its end before this hook did.
    const wasUp = await isOnScreen($, true)
    const now = await gameIn($)
    const comesBack = wasUp && now !== null && isUnderway(now.view)

    await close($)
    await update($, isOpenForTurn, () => comesBack)
    // Worth a word only to someone who played during this turn, and once.
    if (wasUp && movesPlayed() > 0 && now !== null && !now.view.isOver) {
      $.ui.toast(
        comesBack
          ? 'Claude is done. Your game comes back with the next turn.'
          : 'Claude is done. Your game keeps its place.',
      )
    }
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

  if (asked === 'play') {
    // The board has the button's place: there is nothing to bring.
    if (await isOnScreen($, isTurnRunning)) {
      return say('The board is open. /brb closes it.')
    }
    await update($, isPlayAsked, () => true)

    return say('The play button is above the prompt. Click it to open the board.')
  }

  const [verb, typed] = asked.split(/\s+/)
  if (verb === 'invite' && typed === undefined) {
    return say(await playWithFriend($, null))
  }
  if (verb === 'join') {
    return say(await playWithFriend($, typed ?? ''))
  }

  if (await isOnScreen($, isTurnRunning)) {
    await close($)

    return say('BRBbit is closed.')
  }

  // Opened with the command, it is a new game, against the bot.
  await leaveRoom($)
  await openGame($)
  await update($, isOpenedByHand, () => true)
  await update($, isPlayAsked, () => false)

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
    // In a room the move is the server's to allow; otherwise the engine's.
    if ((await roomIn($)) !== null) {
      await pressInRoom($, Number(first))
    } else {
      await pressCell($, Number(first))
    }
  } else if (id === 'set:mode:online') {
    // Not the engine's to arrange: the mod finds a room, and the engine
    // draws what the server says of it.
    if ((await roomIn($)) === null) {
      const outcome = await meetOpponent($, SERVER, await gameOnBoard($))
      // A click that came while a seat was being taken is dropped in silence.
      if (!outcome.ok && outcome.why !== 'already') {
        $.ui.toast(sayOf(outcome, null))
      }
    }
  } else if (id === 'set:mode:bot' && (await roomIn($)) !== null) {
    // Back to the bot: the seat is given up, and the board stays.
    await leaveRoom($)
    await showBot($)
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
      argumentHint: '[on|off|play|invite|join CODE]',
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
    // A seat held before a reload is still held: go on asking about its room.
    if ((await roomIn($)) !== null) {
      watchRoom($)
    }

    return next(e)
  })

  // Typed as its alias `/brbbit`, it is still heard under its name.
  on('command.run', { command: 'brb' }, async ($, e) => {
    // Claude Code is busy while the command runs, and that is no turn.
    const wasAtRest = commandBegins()
    try {
      return await runCommand($, e)
    } finally {
      await commandEnds($, wasAtRest)
    }
  })

  on('ui.message', async ($, e, next) => {
    const pressed =
      typeof e.data === 'object' && e.data !== null ? (e.data as { press?: unknown }).press : null

    if (typeof pressed === 'string') {
      await act($, pressed)
    }

    return next(e)
  })

  // Where the board is drawn with Buttons, a press arrives here: the key of
  // the Button says what was pressed (`cell-4`, `level-hard`, `mode-online`).
  on('ui.press', async ($, e, next) => {
    const [kind, ...rest] = e.element.split('-')
    const what = rest.join('-')

    if (e.plugin === 'brbbit' && e.component === 'AbovePrompt' && what !== '') {
      await act($, kind === 'cell' ? `cell:${what}` : `set:${kind}:${what}`)
    }

    return next(e)
  })

  // What the session is doing, and nothing of what is said in it.
  on('session.state', async ($, e, next) => {
    // A turn, and not a command of the mod's or a dialog (`./turn.ts`).
    const turn = await heard($, e.status)

    if (turn === 'began') {
      forgetMoves()
      // Back at work: a game against someone goes on after this one.
      await goOnPlaying($)
    }
    if (turn === 'ended') {
      await handBack($)
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // What the board shows: the room this session has a seat in, else the
    // game against the bot.
    const now = (await roomIn($)) ?? (await gameIn($))
    isTurnRunning = await isRunning($, e.props.isWorking)

    // A survey has the band while it asks; the game waits behind it.
    if (e.props.hasSurvey) {
      return next(e)
    }

    if (now === null || !(await isOnScreen($, isTurnRunning))) {
      // No board. While a turn runs, the button has the board's place, and
      // at any time once it was asked for.
      const isOfferedNow = isTurnRunning && (await read($, isOffered))
      if (!isOfferedNow && !(await read($, isPlayAsked))) {
        return next(e)
      }

      // Drawn by the mod where it can be: it is then grey to the brackets.
      const canDraw = e.surface === 'terminal' || e.surface === 'desktop'
      if (canDraw && e.props.bodyColumns >= PLAY_COLUMNS) {
        const { Client } = $.ui.resolve(e)

        return <Client key="play" module="./play.tsx" props={null} width={PLAY_COLUMNS} height={1} />
      }

      // Elsewhere it is Claude Code's own button, dim until the pointer or
      // the focus is on it, drawn as the surface draws one.
      const { Button } = $.ui.resolve(e)

      return (
        <Button key="play" label="Play a game" dimColor onPress={() => openFromButton($)}>
          {WORD}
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
