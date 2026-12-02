// BRBbit for Claude Code: a small board in the band directly above the
// prompt. It draws whatever the engine's view says and sends back the action
// of the cell pressed. The rules, the bot and the view all live in the engine
// (see ./engine.ts), so this file knows a board of cells and nothing of any
// one game.
//
// Why the band: it is the one place by the prompt that takes input. The
// status line under the prompt draws but takes neither keys nor clicks, and
// the room to the right of the prompt takes clicks alone.
//
// The game is for the time Claude spends working. The board opens by itself
// a few seconds into a turn and steps aside when Claude hands the turn back,
// the game keeping its place. `/brb` opens and closes it by hand, at once
// even while a turn runs, and `/brb off` stops it opening by itself.
//
// It is drawn to pass for a part of Claude Code: no frame, no title, thin dim
// rules, words for the settings with the chosen one in bold. On a terminal
// and in the desktop app `./board.tsx` draws it and hears the pointer; where
// a surface has no such module, the cells and the words are Buttons. Nothing
// has a hotkey, so a digit that starts a prompt never plays a move. A
// finished game starts the next by itself. Wins and losses are still counted
// and stored (`count`), though nothing draws them for now.

import { atom, read, update } from 'claude-code'
import type { CommandRunInput, EngineInterface, Register, Timer } from 'claude-code'

import type { BoardProps, Json, Level, Match, Mode, Tally, View } from '../types'
import { ask } from './engine'

const GAME = 'tictactoe'
const LEVELS: readonly Level[] = ['easy', 'medium', 'hard']
/** The seat the person takes against the bot: the one that moves first. */
const YOU = 0
/** Long enough to see your own move land before the bot answers. */
const BOT_DELAY_MS = 450
/** A color for each seat, from the person's theme. */
const TONES = ['claude', 'suggestion'] as const
/** How long a finished board stays up before the next game replaces it. */
const RESTART_DELAY_MS = 2200
/** Under this many columns the settings go below the board instead of beside it. */
const WIDE = 36
/** What `./board.tsx` draws: the board, a gap, then the longest row of settings. */
const DRAWN_COLUMNS = 13 + 4 + 20
/**
 * How far into a turn the board opens by itself: a quick answer should not
 * make it flash in and out.
 */
const AUTO_DELAY_MS = 3000

// Change the tag when a match's fields change: it declines what an earlier
// version stored, which outlives a reload.
const match = atom({ plugin: 'brbbit', key: 'match' } as const, null, {
  shape: 'match-3',
})
const tally = atom({ plugin: 'brbbit', key: 'tally' } as const, {
  wins: 0,
  losses: 0,
})
const isShown = atom({ plugin: 'brbbit', key: 'isShown' } as const, false)
const isAuto = atom({ plugin: 'brbbit', key: 'isAuto' } as const, true)

type Played = { state: Json; view: View }

const seed = () => Math.floor(Math.random() * 0x1_0000_0000)

const isBotToMove = (one: Match) =>
  one.mode === 'bot' &&
  one.view.status.kind === 'playing' &&
  one.view.status.toMove !== YOU

const isLevel = (value: unknown): value is Level => LEVELS.includes(value as Level)

const isTally = (value: unknown): value is Tally =>
  typeof value === 'object' &&
  value !== null &&
  Number.isInteger((value as Tally).wins) &&
  Number.isInteger((value as Tally).losses)

const isYourMoveIn = (one: Match) =>
  one.view.status.kind === 'playing' && !one.isBotThinking && !isBotToMove(one)

// Words only where the board does not say it: who won, and whose move it is
// when two people share the keyboard.
const messageOf = (one: Match) => {
  const { status } = one.view

  if (status.kind === 'won' && one.mode === 'bot') {
    return status.winner === YOU ? 'You win' : 'You lose'
  }

  return status.kind !== 'playing' || one.mode === 'local' ? one.view.caption : null
}

/** What `./board.tsx` draws for `one`. */
const boardPropsOf = (one: Match): BoardProps => {
  const canPlay = isYourMoveIn(one)
  const modes = [
    { id: 'mode-bot', word: 'bot', isChosen: one.mode === 'bot' },
    { id: 'mode-local', word: '2 players', isChosen: one.mode === 'local' },
  ]
  const levels = LEVELS.map(level => ({
    id: `level-${level}`,
    word: level,
    isChosen: level === one.level,
  }))

  return {
    cols: one.view.board.cols,
    cells: one.view.board.cells.map(cell => ({
      glyph: cell.glyph,
      tone: cell.tone,
      isDim: cell.dim,
      isLit: cell.highlight,
      canPress: canPlay && cell.action !== null,
      ghost: cell.ghost ?? null,
    })),
    settings: one.mode === 'bot' ? [modes, levels] : [modes],
    message: messageOf(one),
    isOver: one.view.status.kind !== 'playing',
  }
}

// Module variables: a hot reload starts them over, which costs a toast or one
// automatic opening at most.
//
// Moves the person made since the turn began: Claude finishing is worth a
// word only to someone who is in the middle of a game.
let movesThisTurn = 0
// Whether Claude is working, and the timer that opens the board if it still
// is a few seconds on.
let isTurnRunning = false
let opening: Timer | undefined

/** A new game. The side that did not move first in the last one does now. */
const start = async ($: EngineInterface, mode: Mode, level: Level) => {
  const last = await read($, match)
  const first = last === null ? YOU : 1 - last.first
  const fresh = await ask<Played>($, { op: 'new', game: GAME, seed: seed(), first })

  await update($, match, () => ({
    id: seed(),
    game: GAME,
    state: fresh.state,
    view: fresh.view,
    mode,
    level,
    first,
    isBotThinking: false,
  }))

  // When the first move is the bot's, it makes it.
  const now = await read($, match)
  if (now !== null && isBotToMove(now)) {
    await scheduleBot($)
  }
}

/** A fresh game in the mode and at the level last played. */
const open = async ($: EngineInterface) => {
  const last = await read($, match)
  const stored = last === null ? await $.store.get('level').catch(() => undefined) : undefined

  await start($, last?.mode ?? 'bot', last?.level ?? (isLevel(stored) ? stored : 'medium'))
}

const restart = async ($: EngineInterface, id: number) => {
  const now = await read($, match)

  // Only the game that ended: the person may have started another since.
  if (now !== null && now.id === id && now.view.status.kind !== 'playing') {
    await start($, now.mode, now.level)
  }
}

const scheduleRestart = ($: EngineInterface, over: Match) => {
  $.clock.after(RESTART_DELAY_MS, () => {
    void restart($, over.id).catch(() => undefined)
  })
}

/** Shows the board on the game in progress, or on a fresh one if there is none. */
const showBoard = async ($: EngineInterface) => {
  const now = await read($, match)

  if (now === null || now.view.status.kind !== 'playing') {
    await open($)
  }
  await update($, isShown, () => true)
}

const openIfStillWorking = async ($: EngineInterface) => {
  if (isTurnRunning && (await read($, isAuto))) {
    await showBoard($)
  }
}

/** Writes a move's outcome, unless the match moved on while it was computed. */
const land = async ($: EngineInterface, from: Match, played: Played) => {
  const result = { hasLanded: false }

  await update($, match, now => {
    result.hasLanded =
      now !== null && now.id === from.id && now.view.turn === from.view.turn

    return now !== null && result.hasLanded
      ? { ...now, state: played.state, view: played.view, isBotThinking: false }
      : now
  })

  return result.hasLanded
}

const count = async ($: EngineInterface, key: keyof Tally) => {
  const next = { ...(await read($, tally)) }
  next[key] += 1
  await update($, tally, () => next)
  await $.store.set('tally', next)
}

const botMove = async ($: EngineInterface) => {
  const from = await read($, match)

  if (from === null || !isBotToMove(from)) {
    return
  }

  const { action } = await ask<{ action: Json }>($, {
    op: 'bot',
    game: from.game,
    state: from.state,
    level: from.level,
    seed: seed(),
  })
  await advance($, from, action)
}

const scheduleBot = async ($: EngineInterface) => {
  await update($, match, now =>
    now !== null && isBotToMove(now) ? { ...now, isBotThinking: true } : now,
  )
  $.clock.after(BOT_DELAY_MS, () => {
    // A bot that fails must not leave the board waiting on it for ever.
    void botMove($).catch(() =>
      update($, match, now => now && { ...now, isBotThinking: false }),
    )
  })
}

/** Plays `action` on `from` and follows it up: the score, or the bot's reply. */
const advance = async ($: EngineInterface, from: Match, action: Json) => {
  const played = await ask<Played>($, {
    op: 'act',
    game: from.game,
    state: from.state,
    action,
  })

  if (!(await land($, from, played))) {
    return
  }

  const { status } = played.view

  if (status.kind !== 'playing') {
    if (status.kind === 'won' && from.mode === 'bot') {
      await count($, status.winner === YOU ? 'wins' : 'losses')
    }
    scheduleRestart($, from)
  } else if (isBotToMove({ ...from, view: played.view })) {
    await scheduleBot($)
  }
}

const press = async ($: EngineInterface, action: Json) => {
  const from = await read($, match)
  const canPlay =
    from !== null &&
    from.view.status.kind === 'playing' &&
    !from.isBotThinking &&
    !isBotToMove(from)

  if (!canPlay) {
    return
  }

  movesThisTurn += 1
  // The engine refuses a move the board no longer allows: nothing to do.
  await advance($, from, action).catch(() => undefined)
}

const setLevel = async ($: EngineInterface, level: Level) => {
  await update($, match, one => one && { ...one, level })
  await $.store.set('level', level)
}

/** Does what `./board.tsx` says was pressed: a cell, or a word of the settings. */
const choose = async ($: EngineInterface, id: string) => {
  const now = await read($, match)

  if (now === null) {
    return
  }
  // What the module posts is input, not fact: the action played is the one
  // the engine put on that cell, and a word must be one of the settings'.
  if (id.startsWith('cell:')) {
    const action = now.view.board.cells[Number(id.slice('cell:'.length))]?.action

    if (action !== undefined && action !== null) {
      await press($, action)
    }
  } else if (id === 'set:mode-bot' || id === 'set:mode-local') {
    const mode: Mode = id === 'set:mode-bot' ? 'bot' : 'local'

    if (mode !== now.mode) {
      await start($, mode, now.level)
    }
  } else {
    const level = LEVELS.find(one => id === `set:level-${one}`)

    if (level !== undefined) {
      await setLevel($, level)
    }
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
  await open($)
  await update($, isShown, () => true)

  return say(
    (await read($, isAuto))
      ? 'Click a cell to play. /brb closes it; /brb off stops it opening by itself.'
      : 'Click a cell to play. /brb closes it.',
  )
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

    const stored = await $.store.get('tally').catch(() => undefined)
    if (isTally(stored)) {
      await update($, tally, () => ({ wins: stored.wins, losses: stored.losses }))
    }

    // A reload loses the timers: of a bot about to move, of a finished game
    // about to give way to the next.
    const now = await read($, match)
    if (now !== null && isBotToMove(now)) {
      await scheduleBot($)
    } else if (now !== null && now.view.status.kind !== 'playing') {
      await restart($, now.id)
    }

    return next(e)
  })

  // Typed as its alias `/brbbit`, it is still heard under its name.
  on('command.run', { command: 'brb' }, ($, e) => runCommand($, e))

  on('ui.message', async ($, e, next) => {
    const pressed =
      typeof e.data === 'object' && e.data !== null ? (e.data as { press?: unknown }).press : null

    if (typeof pressed === 'string') {
      await choose($, pressed)
    }

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      movesThisTurn = 0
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
      if ((await read($, isAuto)) && (await read($, isShown))) {
        const now = await read($, match)

        await update($, isShown, () => false)
        if (movesThisTurn > 0 && now?.view.status.kind === 'playing') {
          $.ui.toast('Claude is done. Your game keeps its place.')
        }
      }
      movesThisTurn = 0
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, match)

    // A survey has the band while it asks; the game waits behind it.
    if (e.props.hasSurvey || now === null || !(await read($, isShown))) {
      return next(e)
    }

    // Where the surface lets the mod draw the board itself, it does: the
    // pointer then shows the mark it would place, not an inverted bar.
    if (e.surface === 'terminal' || e.surface === 'desktop') {
      if (e.props.bodyColumns >= DRAWN_COLUMNS) {
        const { Client } = $.ui.resolve(e)

        return (
          <Client
            key="board"
            module="./board.tsx"
            props={boardPropsOf(now)}
            width={DRAWN_COLUMNS}
            height={now.view.board.rows * 2 + 1}
          />
        )
      }
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const { status, board } = now.view
    const isYourMove = isYourMoveIn(now)

    // Where the focus ring starts when the band takes the keys: the center
    // while it is free, else the first free cell.
    const free = board.cells.flatMap((cell, index) => (cell.action === null ? [] : [index]))
    const center = Math.floor(board.cells.length / 2)
    const first = free.includes(center) ? center : free[0]

    // A cell is three columns wide, whatever stands on it.
    const cellOf = (index: number) => {
      const cell = board.cells[index]

      if (cell === undefined || cell.glyph === '') {
        if (cell !== undefined && cell.action !== null && isYourMove) {
          return (
            <Button
              key={`cell-${index}`}
              label={`Cell ${index + 1}`}
              plain
              dimColor
              autoFocus={index === first ? true : undefined}
              onPress={() => press($, cell.action)}
            >
              {' · '}
            </Button>
          )
        }

        // Not yours to press right now: the bot is thinking, or the game is over.
        return <Text dimColor>{' · '}</Text>
      }

      return (
        <Text
          color={cell.tone === null ? undefined : TONES[cell.tone % TONES.length]}
          dimColor={cell.dim}
          bold={!cell.dim}
          inverse={cell.highlight}
        >
          {` ${cell.glyph} `}
        </Text>
      )
    }

    // Thin rules between the cells: with them the board is about as tall as
    // it is wide, a terminal cell being twice as tall as wide.
    const rule = Array.from({ length: board.cols }, () => '───').join('┼')
    const columns = Array.from({ length: board.cols }, (_, column) => column)
    const lines = Array.from({ length: board.rows }, (_, row) => row).flatMap(row => [
      ...(row > 0 ? [<Text dimColor>{rule}</Text>] : []),
      <Box>
        {columns.flatMap(column => [
          ...(column > 0 ? [<Text dimColor>│</Text>] : []),
          cellOf(row * board.cols + column),
        ])}
      </Box>,
    ])

    // A setting is its options as words, the chosen one in bold, each a
    // Button: the pointer lights the word it would choose.
    const option = (key: string, word: string, isChosen: boolean, choose: () => unknown) => (
      <Button
        key={key}
        label={isChosen ? `${word}, selected` : word}
        plain
        onPress={() => (isChosen ? undefined : choose())}
      >
        <Text bold={isChosen} dimColor={!isChosen}>
          {word}
        </Text>
      </Button>
    )
    const dot = <Text dimColor>{' · '}</Text>

    const message = messageOf(now)

    return (
      <Box flexDirection={e.props.bodyColumns >= WIDE ? 'row' : 'column'} columnGap={4}>
        <Box flexDirection="column" flexShrink={0}>
          {lines}
        </Box>

        <Box flexDirection="column">
          <Box>
            {option('mode-bot', 'bot', now.mode === 'bot', () => start($, 'bot', now.level))}
            {dot}
            {option('mode-local', '2 players', now.mode === 'local', () =>
              start($, 'local', now.level),
            )}
          </Box>
          {now.mode === 'bot' && (
            <Box>
              {LEVELS.flatMap((level, index) => [
                ...(index > 0 ? [dot] : []),
                option(`level-${level}`, level, level === now.level, () => setLevel($, level)),
              ])}
            </Box>
          )}
          {message !== null && (
            <Box marginTop={1}>
              <Text bold={status.kind !== 'playing'} dimColor={status.kind === 'playing'}>
                {message}
              </Text>
            </Box>
          )}
        </Box>
      </Box>
    )
  })
}
