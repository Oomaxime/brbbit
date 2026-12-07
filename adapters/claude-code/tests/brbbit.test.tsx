import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { layoutOf, whereIs } from '../hooks/layout'
import type { MatchView } from '../hooks/protocol'
import { codeFrom, SERVER } from '../hooks/room'

const BAND = {
  plugin: 'brbbit',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 12,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const

// `/brb`, as typed in the prompt.
const BRB = {
  command: 'brb',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 200 },
} as const

// The band as it is handed to the mod while a turn runs.
const WORKING = { ...BAND, props: { ...BAND.props, isWorking: true } } as const

/** What the session was last said to be doing, in the test that is running. */
let sessionIs: 'busy' | 'waiting' | 'idle' = 'idle'

type Command = Omit<typeof BRB, 'args'> & { args: string }
type Typing = {
  command: { run: (asked: Command) => Promise<unknown> }
  session: { state: (state: { status: 'busy' | 'idle' }) => Promise<unknown> }
}

/**
 * A command typed in the prompt, as Claude Code runs it. While Claude rests,
 * the session is busy for as long as the command takes, and idle again some
 * tens of milliseconds after: read off Claude Code 2.1.333 to 2.1.336, where
 * the mod took that for a turn, and its end closed the board `/brb` had just
 * opened. During a turn the session is busy already, and stays so.
 */
const typed = async ($: Typing, command: Command) => {
  const wasAtRest = sessionIs === 'idle'
  const said = await $.command.run(command)

  if (wasAtRest) {
    await $.session.state({ status: 'busy' })
    await $.session.state({ status: 'idle' })
  }

  return said
}

// Nothing sits beneath the plugin in a test: these hooks stand for Claude
// Code. `claudeCode` is all of it but the store and the clock, which a few
// tests hold themselves.
// `toasts` collects what the mod says in passing.
const claudeCode = (on: On, toasts: string[] = []) => {
  sessionIs = 'idle'
  on('command.register', () => ({ value: { command: 'brb' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => {
    sessionIs = e.status

    return { status: e.status }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  // The real engine.wasm, as the mod read it from its own folder.
  on('wasm.compile', (_, e) => ({ value: { base64: e.base64 } }))
}

// The usual world: a store in memory, holding what an earlier session `kept`,
// and a clock that moves only when the test moves it.
const world = (on: On, kept: Record<string, unknown> = {}, toasts: string[] = []) => {
  claudeCode(on, toasts)
  mock.store(on, kept)

  return mock.clock(on)
}

/** A store the test holds, to read what the mod wrote or to refuse its writes. */
const ownStore = (on: On, isRefusing = false) => {
  const kept = new Map<string, { value: unknown; version: number }>()
  const versionOf = (key: string) => kept.get(key)?.version ?? 0

  on('store.get', (_, e) => {
    const value = kept.get(e.key)?.value

    // A versioned read is answered with the version beside the value.
    return e.isVersioned ? { value, version: versionOf(e.key) } : { value }
  })
  on('store.set', (_, e) => {
    if (isRefusing) {
      return { deny: 'the store is locked' }
    }
    if (e.ifVersion !== undefined && e.ifVersion !== versionOf(e.key)) {
      return { value: { isSet: false, version: versionOf(e.key) } }
    }
    kept.set(e.key, { value: e.value, version: versionOf(e.key) + 1 })

    return { value: { isSet: true, version: versionOf(e.key) } }
  })

  return kept
}

/** A clock whose waits end only when the test ends them, or never. */
const ownClock = (on: On) => {
  const waits: (() => void)[] = []

  on(
    'clock.after',
    () =>
      new Promise<{ value: undefined }>(resolve => {
        waits.push(() => resolve({ value: undefined }))
      }),
  )
  on('clock.now', () => ({ value: 0 }))

  return waits
}

type Found = { type: string; key: string | undefined; text: string; props: Record<string, unknown> }
type Drawing = { find: (query: { type: string }) => Promise<Found | undefined> }
type Part = { text: string; props: Record<string, unknown> }
type Button = { findAll: (query: { in: string; type: string }) => Promise<Part[]> }

/** Which of the mod's own drawings has the band: `play`, `board`, or neither. */
const drawn = async (ui: Drawing) => (await ui.find({ type: 'Client' }))?.key

/** The button as it reads. */
const buttonOf = async (ui: Button) =>
  (await ui.findAll({ in: 'play', type: 'Text' })).map(part => part.text).join('')

/** A click on the button the mod draws itself. */
const PRESS = { type: 'down', button: 'left', x: 4, y: 0 } as const

/**
 * Where to point to press a part of the board the mod draws itself, by the id
 * the drawing gives it (`cell:4`, `set:level:hard`). Asked of the layout, so
 * no test knows a column number.
 */
const at = async (ui: Drawing, id: string) =>
  whereIs(layoutOf(await viewOf(ui), { hover: null, cursor: null }), id)

/** The view the mod's own drawing was handed. */
const viewOf = async (ui: Drawing) => (await ui.find({ type: 'Client' }))?.props.props as MatchView

/** The board as nine characters, a dot for a free cell. */
const marksOn = async (ui: Drawing) =>
  (await viewOf(ui)).board.cells.map(cell => cell.glyph || '.').join('')

/** How many of each mark stand on a board, whatever the cells: `1 X, 1 O`. */
const tally = (board: string) =>
  ['X', 'O'].map(glyph => `${board.split(glyph).length - 1} ${glyph}`).join(', ')

/**
 * Plays against the bot until someone has won: the first free cell each time
 * the move is the person's. Who wins is the bot's seed's to say.
 */
const playOut = async (
  ui: Drawing & { pointer: (event: { type: 'down'; button: 'left'; x: number; y: number }) => Promise<unknown> },
  clock: { advance: (ms: number) => Promise<unknown> },
) => {
  for (let rounds = 0; rounds < 80 && !(await viewOf(ui)).isOver; rounds += 1) {
    const free = (await viewOf(ui)).board.cells.findIndex(cell => cell.action != null)

    if (free >= 0) {
      await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, `cell:${free}`)) })
    }
    await clock.advance(1000)
  }
}

/** A mark as either drawing shows it. */
const mark = (glyph: string) => ({ type: 'Text', text: new RegExp(`^ +${glyph} +$`) }) as const

test('/brb opens the board and /brb again closes it', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Client' })).toBeUndefined()

  await typed($, BRB)
  expect((await ui.find({ type: 'Client' }))?.key).toBe('board')
  // Every cell spans what the middle one does: the lines run half a cell
  // past the edge cells, sideways and, on a row of their own, up and down.
  expect((await ui.find({ in: 'board', type: 'Text', text: /┼/ }))?.text).toBe('╶───┼───┼───╴')
  expect((await ui.find({ in: 'board', type: 'Text', text: /╷/ }))?.text).toBe('    ╷   ╷    ')
  expect((await ui.find({ in: 'board', type: 'Text', text: /╵/ }))?.text).toBe('    ╵   ╵    ')

  await typed($, BRB)
  expect(await ui.find({ type: 'Client' })).toBeUndefined()
  await ui.unmount()
})

test('a click plays the cell, and the pointer shows the mark it would place', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const drawn = async (glyph: string) => (await ui.find({ in: 'board', ...mark(glyph) }))?.props
  const center = await at(ui, 'cell:4')

  // A click on a rule, on the strokes or outside the board plays nothing.
  await ui.pointer({ type: 'down', button: 'left', x: center.x, y: center.y + 1 })
  await ui.pointer({ type: 'down', button: 'left', x: center.x, y: 0 })
  await ui.pointer({ type: 'down', button: 'left', x: -3, y: 9 })
  expect(await drawn('X')).toBeUndefined()

  // Over a free cell: an X in plain weight, neither a standing mark nor an
  // inverted bar.
  await ui.pointer({ type: 'move', ...center })
  expect(await drawn('X')).toMatchObject({ color: 'claude' })
  expect((await drawn('X'))?.bold).toBeFalsy()
  expect((await drawn('X'))?.inverse).toBeFalsy()

  await ui.pointer({ type: 'down', button: 'left', ...center })
  expect((await drawn('X'))?.bold).toBe(true)
  expect(await drawn('O')).toBeUndefined()

  // The bot answers after its pause.
  await clock.advance(1000)
  expect(await drawn('O')).toBeDefined()
  await ui.unmount()
})

test('once clicked, the arrows, Enter and the digits play too', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const drawn = async (glyph: string) => (await ui.find({ in: 'board', ...mark(glyph) }))?.props

  // The first arrow lands on the center; the mark it would place shows there.
  await ui.key({ key: 'down' })
  expect((await drawn('X'))?.bold).toBeFalsy()
  await ui.key({ key: 'return' })
  expect((await drawn('X'))?.bold).toBe(true)

  await clock.advance(1000)
  expect(await drawn('O')).toBeDefined()

  // A digit plays its cell directly: `9` the last one, or `1` the first
  // where the bot has taken the last. Only one of the two lands, since the
  // move is the bot's after it.
  await ui.key({ key: '9' })
  await ui.key({ key: '1' })
  expect(tally(await marksOn(ui))).toBe('2 X, 1 O')
  await ui.unmount()
})

test('opening by hand is always a new game', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  await clock.advance(1000)
  expect(await ui.find({ in: 'board', ...mark('X') })).toBeDefined()

  await typed($, BRB)
  await typed($, BRB)
  // No mark stands on the fresh board, and the bot, whose game it is to
  // open, has not played yet.
  expect((await ui.find({ in: 'board', ...mark('X') }))?.props.bold).toBeFalsy()
  expect(await ui.find({ in: 'board', ...mark('O') })).toBeUndefined()
  await ui.unmount()
})

test('the first move changes hands with every new game', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const drawn = async (glyph: string) => (await ui.find({ in: 'board', ...mark(glyph) }))?.props

  // The first game is yours to open: the bot waits.
  await typed($, BRB)
  await clock.advance(1000)
  expect(await drawn('O')).toBeUndefined()

  // The second is the bot's: it plays without waiting for you.
  await typed($, BRB)
  await typed($, BRB)
  await clock.advance(1000)
  expect((await drawn('O'))?.bold).toBe(true)
  expect(await drawn('X')).toBeUndefined()

  // The third is yours again.
  await typed($, BRB)
  await typed($, BRB)
  await clock.advance(1000)
  expect(await drawn('O')).toBeUndefined()
  await ui.unmount()
})

test('a finished game gives way to the next by itself', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const word = async (text: string) =>
    (await ui.find({ in: 'board', type: 'Text', text: new RegExp(`^${text}$`) }))?.props

  // Beside the board: the bot or someone online, and the bot's level. Two
  // people at one keyboard is not offered.
  expect((await word('bot'))?.bold).toBe(true)
  expect((await word('online'))?.bold).toBeFalsy()
  expect((await word('medium'))?.bold).toBe(true)
  expect(await word('2 players')).toBeUndefined()

  await playOut(ui, clock)
  // The board says who won, in bold, and the winning line is lit: the three
  // marks the winner has.
  const result = await ui.find({ in: 'board', type: 'Text', text: /^You (win|lose)$/ })
  expect(result?.props.bold).toBe(true)
  const winner = result?.text === 'You win' ? 'X' : 'O'
  expect((await ui.find({ in: 'board', ...mark(winner) }))?.props.inverse).toBe(true)

  await clock.advance(3000)
  await clock.advance(1000)
  // A fresh board, and the first move has changed hands: the first game was
  // the person's to open, so the bot has opened this one and waits.
  expect(await ui.find({ in: 'board', type: 'Text', text: /^You (win|lose)$/ })).toBeUndefined()
  expect((await viewOf(ui)).isOver).toBe(false)
  expect(tally(await marksOn(ui))).toBe('0 X, 1 O')
  await ui.unmount()
})

test('a click on a word sets the level, and the level already chosen changes nothing', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const word = async (text: string) =>
    (await ui.find({ in: 'board', type: 'Text', text: new RegExp(`^${text}$`) }))?.props

  expect((await word('medium'))?.bold).toBe(true)
  // Under the pointer, a word that is not chosen is underlined.
  await ui.pointer({ type: 'move', ...(await at(ui, 'set:level:hard')) })
  expect((await word('hard'))?.underline).toBe(true)

  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:level:hard')) })
  expect((await word('hard'))?.bold).toBe(true)
  expect((await word('medium'))?.bold).toBeFalsy()

  // `hard` is now chosen: a click on it changes nothing of the game.
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:level:hard')) })
  expect(await marksOn(ui)).toBe('....X....')
  await ui.unmount()
})

/** Every piece on the board, as its glyph and the number of its cell. */
const piecesOn = async (ui: Drawing) =>
  (await viewOf(ui)).board.cells.flatMap((cell, index) =>
    cell.glyph === '' ? [] : [`${cell.glyph}${index}`],
  )

/** One line of the board as the mod draws it, with what is being aimed at. */
const lineOf = async (ui: Drawing, row: number, aim: { hover: string | null; cursor: number | null }) =>
  (layoutOf(await viewOf(ui), aim)[row] ?? []).map(part => part.text).join('')

/** The cells a seat holds, by their numbers: whose a disc is, is its color's to say. */
const discsOf = async (ui: Drawing, seat: number) =>
  (await viewOf(ui)).board.cells.flatMap((cell, index) => (cell.tone === seat ? [index] : []))

/**
 * A rack as the mod's own drawing shows it at this moment, a string a row of
 * cells: where a disc is on the screen, which is not always where it rests.
 */
const rackOn = async (ui: Button) =>
  (await ui.findAll({ in: 'board', type: 'Box' }))
    .map(row => row.text)
    .filter(text => text.startsWith('│'))
    .map(text => text.slice(1, text.indexOf('│', 1)).replace(/ /g, ''))

/** How many cells the mod's own drawing shows lit at this moment. */
const litOn = async (ui: Button) =>
  (await ui.findAll({ in: 'board', type: 'Text' })).filter(part => part.props.inverse === true).length

const HOLES = '○○○○○○○'

test('a click on a game opens it, and a disc lands at the foot of the column pressed', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const word = async (text: string) =>
    (await ui.find({ in: 'board', type: 'Text', text: new RegExp(`^${text}$`) }))?.props
  const drawn = async (glyph: string) => (await ui.find({ in: 'board', ...mark(glyph) }))?.props
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })

  // The games stand beside the board, under the level, the one on the board
  // in bold. No menu comes before a game.
  expect((await word('tic-tac-toe'))?.bold).toBe(true)
  expect((await word('four in a row'))?.bold).toBeFalsy()
  expect((await viewOf(ui)).settings.map(setting => setting.id)).toEqual(['mode', 'level', 'game'])

  // A click on the other opens it at once: seven columns of six, drawn as
  // the rack it is, a hole a free cell and a line a row inside a frame.
  // Ruled as the first game is, it would be thirteen lines tall.
  await click('set:game:fourinarow')
  expect((await word('four in a row'))?.bold).toBe(true)
  expect((await word('tic-tac-toe'))?.bold).toBeFalsy()
  const view = await viewOf(ui)
  expect([view.game, view.board.rows, view.board.cols]).toEqual(['fourinarow', 6, 7])
  expect(view.board.upright).toBe(true)
  expect(layoutOf(view, { hover: null, cursor: null }).length).toBe(8)
  expect((await ui.find({ type: 'Client' }))?.props.height).toBe(8)
  expect(await ui.find({ in: 'board', type: 'Text', text: /[┼╷╵]/ })).toBeUndefined()
  expect(await lineOf(ui, 0, { hover: null, cursor: null })).toMatch(/^╭─{23}╮ /)
  expect(await lineOf(ui, 7, { hover: null, cursor: null })).toMatch(/^╰─{23}╯ /)
  expect(await rackOn(ui)).toEqual(Array(6).fill(HOLES))
  // The level is the person's, whatever the game.
  expect((await word('medium'))?.bold).toBe(true)

  // The pointer at the top of a column shows the disc at its foot, where it
  // would land, in plain weight: not under the pointer, where it would not.
  await ui.pointer({ type: 'move', ...(await at(ui, 'cell:3')) })
  expect(await drawn('●')).toMatchObject({ color: 'claude' })
  expect((await drawn('●'))?.bold).toBeFalsy()
  const aimed = { hover: 'cell:3', cursor: null }
  expect(await lineOf(ui, 1, aimed)).toMatch(/^│  ○  ○  ○  ○  ○  ○  ○  │ /)
  expect(await lineOf(ui, 6, aimed)).toMatch(/^│  ○  ○  ○  ●  ○  ○  ○  │ /)

  // A click there drops it, and the bot answers after its pause: the same
  // disc in the other color, which is all that says whose it is.
  await click('cell:3')
  expect(await piecesOn(ui)).toEqual(['●38'])
  expect((await drawn('●'))?.bold).toBe(true)
  await clock.advance(1000)
  expect((await piecesOn(ui)).length).toBe(2)
  expect([(await discsOf(ui, 0)).length, (await discsOf(ui, 1)).length]).toEqual([1, 1])
  await ui.advance(400)
  // In bold, the discs that stand: the one the pointer promises is not.
  const colors = (await ui.findAll({ in: 'board', type: 'Text' }))
    .filter(part => part.text === ' ● ' && part.props.bold === true)
    .map(part => part.props.color)
  expect(colors.sort()).toEqual(['claude', 'suggestion'])

  // A press on a disc is a press on its column: the next one lands on top.
  await click('cell:38')
  const mine = await discsOf(ui, 0)
  expect(mine.length).toBe(2)
  expect([31, 24]).toContain(mine[0])

  // Closed and opened again, it is a new game of the same game.
  await typed($, BRB)
  await typed($, BRB)
  expect((await viewOf(ui)).game).toBe('fourinarow')
  expect((await piecesOn(ui)).length).toBe(0)

  // And a click on the first game brings it back, rules and all.
  await clock.advance(1000)
  await click('set:game:tictactoe')
  expect((await viewOf(ui)).board.cells.length).toBe(9)
  expect((await ui.find({ in: 'board', type: 'Text', text: /┼/ }))?.text).toBe('╶───┼───┼───╴')
  await ui.unmount()
})

test('on a rack the arrows walk the columns, and Enter drops the disc', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:game:fourinarow')) })
  const drawn = async (glyph: string) => (await ui.find({ in: 'board', ...mark(glyph) }))?.props

  // The first arrow lands in the middle column: the disc shows at its foot.
  await ui.key({ key: 'down' })
  expect((await drawn('●'))?.bold).toBeFalsy()
  expect(await lineOf(ui, 6, { hover: null, cursor: 24 })).toMatch(
    /^│  ○  ○  ○  ●  ○  ○  ○  │ /,
  )
  // One to the right, and Enter: it drops in the next column.
  await ui.key({ key: 'right' })
  await ui.key({ key: 'return' })
  expect(await piecesOn(ui)).toEqual(['●39'])
  // No digit plays on a board of more than nine cells.
  await ui.key({ key: '1' })
  expect(await piecesOn(ui)).toEqual(['●39'])
  await ui.unmount()
})

test('a disc falls down its column, and the line it makes blinks once it is down', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })
  await click('set:game:fourinarow')

  // The engine has the disc at the foot of the column at once. The drawing
  // shows it at the top, then a row lower with each frame, until it rests.
  await click('cell:3')
  expect(await piecesOn(ui)).toEqual(['●38'])
  expect(await rackOn(ui)).toEqual(['○○○●○○○', ...Array(5).fill(HOLES)])
  await ui.advance(40)
  expect((await rackOn(ui)).indexOf('○○○●○○○')).toBe(1)
  await ui.advance(120)
  expect((await rackOn(ui)).indexOf('○○○●○○○')).toBe(4)
  await ui.advance(40)
  expect(await rackOn(ui)).toEqual([...Array(5).fill(HOLES), '○○○●○○○'])
  await ui.advance(400)
  expect(await rackOn(ui)).toEqual([...Array(5).fill(HOLES), '○○○●○○○'])

  // The bot's disc comes down the same way. The pointer has left the board,
  // so that no disc shows where a press would land.
  await ui.pointer({ type: 'leave', x: 0, y: 0 })
  await clock.advance(1000)
  const [theirs] = await discsOf(ui, 1)
  expect(theirs).toBeDefined()
  expect((await rackOn(ui))[0]).toContain('●')
  await ui.advance(400)
  expect((await rackOn(ui))[0]).toBe(HOLES)
  expect((await rackOn(ui)).join('').split('●').length - 1).toBe(2)

  // A board that comes up with a game on it shows the position, and plays
  // no move back.
  await ui.unmount()
  const again = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await rackOn(again))[0]).toBe(HOLES)
  expect((await rackOn(again)).join('').split('●').length - 1).toBe(2)

  // To the end of the game: the line that wins it is not lit while the disc
  // that makes it is still on its way down.
  await playOut(again, clock)
  const lined = (await viewOf(again)).board.cells.filter(cell => cell.highlight).length
  expect(lined).toBeGreaterThanOrEqual(4)
  expect(await litOn(again)).toBe(0)
  // Once it is down the line is lit, goes out, and is lit for good.
  await again.advance(200)
  expect(await litOn(again)).toBe(lined)
  await again.advance(160)
  expect(await litOn(again)).toBe(0)
  await again.advance(160)
  expect(await litOn(again)).toBe(lined)
  await again.advance(1000)
  expect(await litOn(again)).toBe(lined)

  // The next game opens by itself, and the bot's first disc falls into it.
  await clock.advance(3000)
  await clock.advance(1000)
  expect((await piecesOn(again)).length).toBe(1)
  expect((await rackOn(again))[0]).toContain('●')
  await again.advance(400)
  expect((await rackOn(again))[5]).toContain('●')
  await again.unmount()
})

test('nothing moves for someone who asked for less motion', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.setMotionReduced(true)
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:game:fourinarow')) })

  // The disc is where it rests at once.
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:3')) })
  expect(await rackOn(ui)).toEqual([...Array(5).fill(HOLES), '○○○●○○○'])

  // And the line that ends the game is lit from the first.
  await playOut(ui, clock)
  const lined = (await viewOf(ui)).board.cells.filter(cell => cell.highlight).length
  expect(lined).toBeGreaterThanOrEqual(4)
  expect(await litOn(ui)).toBe(lined)
  await ui.advance(200)
  expect(await litOn(ui)).toBe(lined)
  await ui.unmount()
})

test('a session that starts later opens the game last chosen', async ($, on) => {
  const kept = ownStore(on)
  claudeCode(on)
  mock.clock(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:game:fourinarow')) })
  // The choice went into the profile, which every session shares.
  expect(kept.get('profile')?.value).toMatchObject({ game: 'fourinarow' })
  await ui.unmount()
})

test('a profile that names a game opens it, with no board opened before', async ($, on) => {
  world(on, { profile: { mode: 'bot', level: 'easy', game: 'fourinarow', scores: {} } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await viewOf(ui)).game).toBe('fourinarow')
  expect((await viewOf(ui)).board.cells.length).toBe(42)
  await ui.unmount()
})

test('what an earlier session kept is found again', async ($, on) => {
  // The engine's profile, as the mod stored it whole in an earlier session.
  world(on, {
    profile: { mode: 'local', level: 'hard', scores: {} },
    auto: false,
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // `/brb off` was kept: Claude at work offers no game.
  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })
  await $.session.state({ status: 'busy' })
  expect(await drawn(ui)).toBeUndefined()

  // And the game opens at the level kept. Two players is no longer on offer:
  // a profile kept from when it was opens against the bot.
  await typed($, BRB)
  const word = async (text: string) =>
    (await ui.find({ in: 'board', type: 'Text', text: new RegExp(`^${text}$`) }))?.props
  expect((await word('hard'))?.bold).toBe(true)
  expect(await word('2 players')).toBeUndefined()
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  expect((await viewOf(ui)).board.cells.every(cell => cell.action == null)).toBe(true)
  await ui.unmount()
})

test('nothing opens unasked: a button comes with the turn, and a press opens the board for that turn', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, {}, toasts)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // At rest, nothing.
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await drawn(ui)).toBeUndefined()

  // A turn starts: one compact line, at once, and no board.
  await $.session.state({ status: 'busy' })
  await ui.redraw(WORKING.props)
  expect(await drawn(ui)).toBe('play')
  expect((await ui.find({ type: 'Client' }))?.props).toMatchObject({ width: 8, height: 1 })
  // It reads as Claude Code's own buttons do, between brackets.
  expect(await buttonOf(ui)).toBe('[ play ]')

  // The press gives the button's place to the board.
  await ui.pointer(PRESS)
  expect(await drawn(ui)).toBe('board')
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  await clock.advance(1000)

  // Waiting on the person, for a permission say, is not being done.
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  expect(await drawn(ui)).toBe('board')

  // Claude hands the turn back: the board steps aside, and someone in the
  // middle of a game is told that it will be back.
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBeUndefined()
  expect(toasts).toEqual(['Claude is done. Your game comes back with the next turn.'])

  // The next turn brings it back by itself, where it was left: no button to
  // press in the middle of a game.
  await $.session.state({ status: 'busy' })
  await ui.redraw(WORKING.props)
  expect(await drawn(ui)).toBe('board')
  expect(tally(await marksOn(ui))).toBe('1 X, 1 O')
  await ui.unmount()
})

test('only a game the person is in the middle of comes back by itself', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, {}, toasts)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const turn = async () => {
    await $.session.state({ status: 'busy' })
    await ui.redraw(WORKING.props)
  }
  const done = async () => {
    await ui.redraw(BAND.props)
    await $.session.state({ status: 'idle' })
  }

  // A board opened and not touched is no game yet: the button is back at the
  // next turn, and nobody is told anything.
  await turn()
  await ui.pointer(PRESS)
  expect(await drawn(ui)).toBe('board')
  await done()
  await turn()
  expect(await drawn(ui)).toBe('play')
  expect(toasts).toEqual([])

  // One move, and the turn ends before the bot has answered: the game is
  // theirs all the same, and comes back.
  await ui.pointer(PRESS)
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  await done()
  await turn()
  expect(await drawn(ui)).toBe('board')
  await clock.advance(1000)
  expect(tally(await marksOn(ui))).toBe('1 X, 1 O')

  // A turn during which they do not play changes nothing: it is still their
  // game, and it is back at the one after. Nothing is said a second time.
  await done()
  await turn()
  expect(await drawn(ui)).toBe('board')
  expect(toasts).toEqual(['Claude is done. Your game comes back with the next turn.'])

  // Closed by hand, it stays closed: the button has its place for the rest
  // of the turn and at the next, and brings the game back when pressed.
  await typed($, BRB)
  expect(await drawn(ui)).toBe('play')
  await done()
  await turn()
  expect(await drawn(ui)).toBe('play')
  await ui.pointer(PRESS)
  expect(tally(await marksOn(ui))).toBe('1 X, 1 O')

  // A game that is over is not one to come back to.
  await playOut(ui, clock)
  expect((await viewOf(ui)).isOver).toBe(true)
  await done()
  await turn()
  expect(await drawn(ui)).toBe('play')
  await ui.unmount()
})

test('the button is grey and still, and stands out under the pointer', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })
  const parts = () => ui.findAll({ in: 'play', type: 'Text' })

  // Nothing on it draws the eye: one grey text, with no color of its own.
  expect((await parts()).map(part => part.text)).toEqual(['[ play ]'])
  expect((await parts())[0]?.props).toMatchObject({ dimColor: true })
  expect((await parts())[0]?.props.color).toBeUndefined()

  // And nothing on it moves, however long the turn.
  await ui.advance(60000)
  expect((await parts()).map(part => part.text)).toEqual(['[ play ]'])
  expect((await parts())[0]?.props.dimColor).toBe(true)

  // Under the pointer it comes to full strength, and goes grey again after.
  await ui.pointer({ type: 'move', x: 4, y: 0 })
  expect((await parts())[0]?.props.dimColor).toBe(false)
  await ui.pointer({ type: 'leave', x: 4, y: 0 })
  expect((await parts())[0]?.props.dimColor).toBe(true)

  // Enter plays too, once the button has the focus.
  await ui.key({ key: 'return' })
  expect(await drawn(ui)).toBe('board')
  await ui.unmount()
})

test('with only a background agent at work, the prompt is left alone', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // The session is busy, but no turn is running: nothing is offered.
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await $.session.state({ status: 'busy' })
  expect(await drawn(ui)).toBeUndefined()

  // A board opened for a turn steps aside with it, though the session stays
  // busy, and comes back with the next turn.
  await ui.redraw(WORKING.props)
  await ui.pointer(PRESS)
  expect(await drawn(ui)).toBe('board')
  await ui.redraw(BAND.props)
  expect(await drawn(ui)).toBeUndefined()
  await ui.redraw(WORKING.props)
  expect(await drawn(ui)).toBe('board')
  await ui.unmount()
})

test('/brb play brings the button at once, until it is pressed or Claude is next done', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  // At rest there is no button: it comes with a turn. Asked for, it is there.
  expect(await drawn(ui)).toBeUndefined()
  expect(await brb($, 'play')).toBe(
    'The play button is above the prompt. Click it to open the board.',
  )
  expect(await drawn(ui)).toBe('play')
  expect(await buttonOf(ui)).toBe('[ play ]')

  // Pressed while Claude rests, it opens the board to stay. With the board
  // up there is no button to bring, and none is left when the board closes.
  await ui.pointer(PRESS)
  expect(await drawn(ui)).toBe('board')
  expect(await brb($, 'play')).toBe('The board is open. /brb closes it.')
  await typed($, BRB)
  expect(await drawn(ui)).toBeUndefined()

  // Not pressed, it goes when Claude next hands the turn back, as the button
  // that comes by itself does.
  await brb($, 'play')
  await $.session.state({ status: 'busy' })
  await ui.redraw(WORKING.props)
  expect(await drawn(ui)).toBe('play')
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBeUndefined()

  // It comes where the game is not offered too, and goes the same way.
  await typed($, { ...BRB, args: 'off' })
  await $.session.state({ status: 'busy' })
  await ui.redraw(WORKING.props)
  expect(await drawn(ui)).toBeUndefined()
  await brb($, 'play')
  expect(await drawn(ui)).toBe('play')
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBeUndefined()
  await ui.unmount()
})

test('a board opened with /brb while Claude rests stays until the next turn is over', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await typed($, BRB)
  expect(await drawn(ui)).toBe('board')

  // A turn starts: it is still there. The turn ends: it steps aside.
  await $.session.state({ status: 'busy' })
  await ui.redraw(WORKING.props)
  expect(await drawn(ui)).toBe('board')
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBeUndefined()
  await ui.unmount()
})

test('a command typed while Claude rests is no turn, and neither is a dialog', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  // What Claude Code does around a command, a step at a time: it is busy,
  // tells the band that a turn is running, then is idle and says so.
  const busy = async () => {
    await $.session.state({ status: 'busy' })
    await ui.redraw(WORKING.props)
  }
  const idle = async () => {
    await ui.redraw(BAND.props)
    await $.session.state({ status: 'idle' })
  }

  // `/brb`: the board is there while the session is busy with the command,
  // and still there when it is idle again.
  await $.command.run(BRB)
  await busy()
  expect(await drawn(ui)).toBe('board')
  await idle()
  expect(await drawn(ui)).toBe('board')

  // A dialog opened while Claude rests, `/model` or `/cost`, is `waiting`
  // and then idle. Nothing ran, and nothing closes.
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBe('board')

  // `/brb` closes it. Busy with that, the band offers no game: no button
  // shows for the time of a command.
  await $.command.run(BRB)
  await busy()
  expect(await drawn(ui)).toBeUndefined()
  await idle()
  expect(await drawn(ui)).toBeUndefined()

  // `/brb play`: the button it brings outlasts the command that brought it.
  await $.command.run({ ...BRB, args: 'play' })
  await busy()
  expect(await drawn(ui)).toBe('play')
  await idle()
  expect(await drawn(ui)).toBe('play')
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBe('play')

  // And a turn is still a turn, right after: the button goes with it.
  await busy()
  expect(await drawn(ui)).toBe('play')
  await idle()
  expect(await drawn(ui)).toBeUndefined()
  await ui.unmount()
})

test('a command that takes its time keeps the session busy, and that is no turn either', async ($, on) => {
  // A store that answers when the test lets it: the command is held where
  // it reads what was kept, as it is held on the network by `/brb invite`.
  let answer = () => {}
  let isHolding = false
  const held = new Promise<void>(resolve => {
    answer = resolve
  })
  claudeCode(on)
  mock.clock(on)
  on('store.get', async () => {
    if (isHolding) {
      await held
    }

    return { value: undefined }
  })
  on('store.set', () => ({ value: { isSet: true, version: 1 } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  // Claude Code says busy while the command is still running: the mod hears
  // of it before the store has answered, and the command returns after.
  isHolding = true
  let hasReturned = false
  const ran = $.command.run(BRB).then(() => {
    hasReturned = true
  })
  await $.session.state({ status: 'busy' })
  await ui.redraw(WORKING.props)
  expect(hasReturned).toBe(false)
  answer()
  await ran
  expect(await drawn(ui)).toBe('board')
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBe('board')
  await ui.unmount()
})

test('/brb off takes the button away, and /brb still opens the board', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, { ...BRB, args: 'off' })

  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })
  await $.session.state({ status: 'busy' })
  expect(await drawn(ui)).toBeUndefined()

  // Opened with the command, it stays when Claude is done.
  await typed($, BRB)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBe('board')

  // `/brb` closes it, and `/brb on` brings the button back.
  await typed($, BRB)
  expect(await drawn(ui)).toBeUndefined()
  await typed($, { ...BRB, args: 'on' })
  expect(await drawn(ui)).toBe('play')

  // And `/brb` closes a board the button opened.
  await ui.pointer(PRESS)
  expect(await drawn(ui)).toBe('board')
  await typed($, BRB)
  expect(await drawn(ui)).toBe('play')
  await ui.unmount()
})

test("where the mod cannot draw the button itself, it is Claude Code's own, with no hotkey", async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })

  // A surface with no module of the mod's, and a terminal too narrow for the line.
  const narrow = { ...WORKING, props: { ...WORKING.props, bodyColumns: 6 }, surface: 'terminal' } as const
  for (const band of [{ ...WORKING, surface: 'vscode' } as const, narrow]) {
    const ui = await $.ui.mount(band)

    expect(await drawn(ui)).toBeUndefined()
    expect((await ui.find({ key: 'play' }))?.text).toBe('play')
    // Dim, as the one the mod draws: the surface brings it out under the pointer.
    expect((await ui.find({ key: 'play' }))?.props.dimColor).toBe(true)
    expect((await ui.find({ key: 'play' }))?.props.hotkey).toBeUndefined()
    // Not plain: the surface gives it the look of its own buttons.
    expect((await ui.find({ key: 'play' }))?.props.plain).toBeUndefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...WORKING, surface: 'vscode' })
  await ui.press({ key: 'play' })
  expect(await ui.find({ key: 'play' })).toBeUndefined()
  expect(await ui.find({ key: 'cell-0' })).toBeDefined()
  await ui.unmount()
})

test('where the mod cannot draw the board itself, the cells and words are buttons', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await typed($, BRB)

  for (const surface of ['vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect(await ui.find({ type: 'Client' })).toBeUndefined()
    expect(await ui.find({ key: 'cell-0' })).toBeDefined()
    expect((await ui.find({ key: 'level-medium' }))?.props.label).toBe('medium, selected')
    // No digit or letter typed by mistake plays a cell or changes a setting.
    for (const key of ['cell-0', 'level-easy', 'level-hard', 'mode-bot', 'mode-online']) {
      expect((await ui.find({ key }))?.props.hotkey).toBeUndefined()
    }
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  await ui.press({ key: 'cell-4' })
  expect(await ui.find(mark('X'))).toBeDefined()
  // No cell takes a press while the bot is to move.
  expect(await ui.find({ key: 'cell-0' })).toBeUndefined()
  await clock.advance(1000)
  expect(await ui.find(mark('O'))).toBeDefined()

  await ui.press({ key: 'level-hard' })
  expect((await ui.find({ key: 'level-hard' }))?.props.label).toBe('hard, selected')
  await ui.unmount()

  // A rack is a rack here too, a frame around a hole a cell, and a press on
  // any free cell of a column puts a disc at its foot. Nothing falls: a
  // Button shows the disc where it rests.
  const tall = await $.ui.mount({ ...BAND, surface: 'vscode' })
  await tall.press({ key: 'game-fourinarow' })
  expect((await tall.find({ key: 'game-fourinarow' }))?.props.label).toBe('four in a row, selected')
  expect(await tall.find({ type: 'Text', text: /┼/ })).toBeUndefined()
  expect((await tall.find({ type: 'Text', text: /╭/ }))?.text).toBe(`╭${'─'.repeat(21)}╮`)
  expect((await tall.find({ type: 'Text', text: /╰/ }))?.text).toBe(`╰${'─'.repeat(21)}╯`)
  expect((await tall.find({ key: 'cell-41' }))?.text).toBe(' ○ ')
  await tall.press({ key: 'cell-3' })
  expect(await tall.find(mark('●'))).toBeDefined()
  expect(await tall.find({ key: 'cell-38' })).toBeUndefined()
  await tall.press({ key: 'game-tictactoe' })
  await tall.unmount()

  // A terminal too narrow for the drawing falls back the same way.
  const narrow = await $.ui.mount({
    ...BAND,
    props: { ...BAND.props, bodyColumns: 30 },
    surface: 'terminal',
  })
  expect(await narrow.find({ type: 'Client' })).toBeUndefined()
  // A word of the settings, not a cell: the bot may have taken any cell.
  expect((await narrow.find({ key: 'level-easy' }))?.type).toBe('Button')
  await narrow.unmount()
})

test('a survey takes the band back while it asks', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({
    ...BAND,
    props: { ...BAND.props, hasSurvey: true },
    surface: 'terminal',
  })

  expect(await ui.find({ type: 'Client' })).toBeUndefined()
  await ui.unmount()
})

test('the wait of a finished game does not replace a game started since', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  // A game is played to its end. The next one is at most 2.2 s away.
  await playOut(ui, clock)
  expect((await viewOf(ui)).isOver).toBe(true)

  // A moment later the person asks for a new game themselves: closing the
  // board and opening it again. It is the bot's to open, and the bot does.
  await clock.advance(300)
  await typed($, BRB)
  await typed($, BRB)
  expect(await marksOn(ui)).toBe('.........')
  await clock.advance(600)
  const board = await marksOn(ui)
  expect(tally(board)).toBe('0 X, 1 O')

  // The finished game's wait comes due: it must leave this game alone.
  await clock.advance(5000)
  expect(await marksOn(ui)).toBe(board)
  await ui.unmount()
})

test('a reload loses the waits, and the bot still makes the move it owed', async ($, on) => {
  claudeCode(on)
  mock.store(on)
  const waits = ownClock(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })

  // The person plays, then clicks the level already chosen, which changes
  // nothing: the bot's move is still owed.
  await click('cell:4')
  await click('set:level:medium')
  expect(await marksOn(ui)).toBe('....X....')
  expect(waits.length).toBe(1)

  // The reload: the wait is lost, never to end, and the mod starts again.
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(waits.length).toBe(2)

  // It arranged the wait again from what it had stored: the bot plays.
  waits[1]?.()
  for (let tries = 0; tries < 50 && !(await marksOn(ui)).includes('O'); tries += 1) {
    // The move lands a few turns of the event loop after the wait ends.
  }
  expect(tally(await marksOn(ui))).toBe('1 X, 1 O')
  await ui.unmount()
})

test('a store that refuses to write does not stop the game', async ($, on) => {
  claudeCode(on)
  ownStore(on, true)
  const clock = mock.clock(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })

  // A new level is a change to the profile, which the store refuses to keep.
  await click('cell:4')
  await click('set:level:hard')
  await clock.advance(1000)
  // The bot has answered all the same.
  expect(tally(await marksOn(ui))).toBe('1 X, 1 O')
  await ui.unmount()
})

test('the profile is kept whole, and a newer one from another session is left alone', async ($, on) => {
  claudeCode(on)
  const kept = ownStore(on)
  mock.clock(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await typed($, BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })

  await click('set:level:hard')
  // The mod wrote what the engine handed it, without looking inside.
  expect(kept.get('profile')?.value).toMatchObject({ level: 'hard', mode: 'bot' })

  // Another session writes the profile. This one reads it afresh for its next
  // request, so what it writes builds on that and not on what it knew.
  kept.set('profile', {
    value: { mode: 'bot', level: 'hard', scores: { tictactoe: { wins: 9, losses: 2, draws: 0 } } },
    version: 5,
  })
  await click('set:level:easy')
  expect(kept.get('profile')?.value).toMatchObject({
    level: 'easy',
    scores: { tictactoe: { wins: 9 } },
  })
  await ui.unmount()
})

// ---------------------------------------------------------------------------
// Against a friend: a room on a game server (`hooks/room.ts`).

// The mod reaches one address, its own (`SERVER` in `hooks/room.ts`), and a
// stand-in answers there: no test reaches the network.
const KEYS = ['0123456789abcdef0123456789abcdef', 'fedcba9876543210fedcba9876543210'] as const

type Kept = {
  /** The game the room was asked for: the first there is, where none was named. */
  game: string
  marks: [number[], number[]]
  /** Four in a row: the seats of each column's discs, from the foot up. */
  columns: number[][]
  toMove: number
  winner: number | null
  /** One key a seat taken. */
  keys: string[]
  revision: number
  isOtherAway: boolean
  /** Opened for anyone, by someone who asked for an opponent. */
  isPublic?: boolean
  /** The other seat was given up. */
  isOtherGone?: boolean
}

/**
 * A game server in memory, standing where the real one would: the routes of
 * crates/brbbit-server, between two seats. It is no referee: it takes any
 * move from the seat whose turn it is. It keeps every request it was sent,
 * for a test to read, and a test may reach into its rooms to play the
 * friend's part.
 */
const gameServer = (on: On) => {
  const rooms = new Map<string, Kept>()
  const sent: { method: string; url: string; key: string | null; body: string | null }[] = []
  // What it answers in place of doing its work: a status, or `0` for silence.
  const instead: { status: number | null } = { status: null }
  // What a test wants said of a room in place of the truth.
  const lie: { snapshot: ((told: Record<string, unknown>) => unknown) | null } = { snapshot: null }

  const told = (code: string, room: Kept, seat: number) => {
    const truth = {
      room: code,
      game: room.game,
      seat,
      revision: room.revision,
      isFull: room.keys.length === 2,
      isPublic: room.isPublic === true,
      isOtherAway: room.isOtherAway,
      isOtherGone: room.isOtherGone === true,
      state:
        room.game === 'fourinarow'
          ? { columns: room.columns, toMove: room.toMove, winner: room.winner }
          : { marks: room.marks, toMove: room.toMove, winner: room.winner },
    }

    return lie.snapshot === null ? truth : lie.snapshot(truth)
  }
  /** A room with its first seat taken, for the game a request named. */
  const opened = (body: string | null, isPublic: boolean): Kept => ({
    game: (JSON.parse(body ?? '{}') as { game?: string }).game ?? 'tictactoe',
    marks: [[], []],
    columns: [[], [], [], [], [], [], []],
    toMove: 0,
    winner: null,
    keys: [KEYS[0]],
    revision: 0,
    isOtherAway: false,
    isPublic,
  })
  const answer = (status: number, body: unknown) => ({
    value: {
      status,
      ok: status >= 200 && status < 300,
      headers: {},
      text: body === null ? '' : JSON.stringify(body),
    },
  })

  on('http.fetch', (_, e) => {
    const method = e.init?.method ?? 'GET'
    const key = (e.init?.headers?.authorization ?? '').replace(/^Bearer /, '') || null
    const body = typeof e.init?.body === 'string' ? e.init.body : null
    sent.push({ method, url: e.url, key, body })

    if (instead.status === 0) {
      return { deny: 'the server is not there' }
    }
    if (instead.status !== null) {
      return answer(instead.status, { error: 'not now' })
    }
    if (method === 'POST' && e.url === `${SERVER}/v1/seats`) {
      // Nobody is ever waiting here: whoever asks waits, until a test seats
      // someone across from them.
      const room = opened(body, true)
      rooms.set('PQRSTU', room)

      return answer(201, { key: KEYS[0], snapshot: told('PQRSTU', room, 0) })
    }
    if (!e.url.startsWith(`${SERVER}/v1/rooms`)) {
      return answer(404, { error: 'there is nothing here' })
    }

    const [code, what] = e.url.slice(`${SERVER}/v1/rooms`.length).split('/').slice(1)
    if (code === undefined) {
      const room = opened(body, false)
      rooms.set('K7QF2M', room)

      return answer(201, { key: KEYS[0], snapshot: told('K7QF2M', room, 0) })
    }

    const room = rooms.get(code)
    if (room === undefined) {
      return answer(404, { error: 'there is no such room' })
    }
    if (what === 'seats') {
      if (room.keys.length === 2) {
        return answer(409, { error: 'the room is full' })
      }
      room.keys.push(KEYS[1])
      room.revision += 1

      return answer(201, { key: KEYS[1], snapshot: told(code, room, 1) })
    }

    const seat = room.keys.indexOf(key ?? '')
    if (seat < 0) {
      return answer(401, { error: 'that key opens no seat here' })
    }
    if (what === 'seat') {
      rooms.delete(code)

      return answer(204, null)
    }
    if (what === 'moves') {
      const action = (JSON.parse(body ?? '{}') as { action?: { cell?: number; column?: number } })
        .action
      // A mark on a cell or a disc in a column, as the room's game has it.
      const place = room.game === 'fourinarow' ? action?.column : action?.cell
      if (room.toMove !== seat || place === undefined) {
        return answer(409, { error: 'it is not your move' })
      }
      if (room.game === 'fourinarow') {
        room.columns[place]?.push(seat)
      } else {
        room.marks[seat as 0 | 1].push(place)
      }
      room.toMove = 1 - seat
      room.revision += 1
    }

    return answer(200, { snapshot: told(code, room, seat) })
  })

  return {
    rooms,
    sent,
    instead,
    lie,
    /** The friend takes the other seat. */
    join(code: string) {
      const room = rooms.get(code)
      room?.keys.push(KEYS[1])
      if (room !== undefined) {
        room.revision += 1
      }
    },
    /** The game in the room ends, won by `winner` with the top row. */
    finish(code: string, winner: 0 | 1) {
      const room = rooms.get(code)
      if (room !== undefined) {
        room.marks = winner === 0 ? [[0, 1, 2], [3, 4]] : [[3, 4, 8], [0, 1, 2]]
        room.toMove = winner
        room.winner = winner
        room.revision += 1
      }
    },
    /** The next game opens in the room, the other seat moving first. */
    next(code: string) {
      const room = rooms.get(code)
      if (room !== undefined) {
        room.marks = [[], []]
        room.toMove = 1
        room.winner = null
        room.revision += 1
      }
    },
    /** A seat plays a cell, as its own client would have asked. */
    play(code: string, seat: 0 | 1, cell: number) {
      const room = rooms.get(code)
      if (room !== undefined) {
        room.marks[seat].push(cell)
        room.toMove = 1 - seat
        room.revision += 1
      }
    },
  }
}

/** `/brb` with words after it, and what it answers. */
const brb = async ($: Typing, args: string) =>
  ((await typed($, { ...BRB, args })) as { text?: string } | undefined)?.text ?? ''

/** The words beside the board, if any. */
const noteOn = async (ui: Drawing) => (await viewOf(ui)).message?.text ?? null

/** How many cells a press would play. */
const pressable = async (ui: Drawing) =>
  (await viewOf(ui)).board.cells.filter(cell => cell.action != null).length

test('invite opens a room, and each move reaches the other side', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  // The reply says what the friend types, and the board shows the code too.
  expect(await brb($, 'invite')).toBe(
    'Room K7QF2M is open. Your friend types: /brb join K7QF2M',
  )
  expect(await drawn(ui)).toBe('board')
  expect(await noteOn(ui)).toBe('Waiting for a friend · K7QF2M')
  expect(await pressable(ui)).toBe(0)
  // No level against a friend. The modes say the game is online.
  expect((await viewOf(ui)).settings.map(setting => setting.id)).toEqual(['mode'])
  expect((await viewOf(ui)).settings[0]?.options.find(option => option.isChosen)?.id).toBe('online')
  // Opening a room sent no key, having none, and nothing but a ticket and
  // which game the room is for. The ticket is a name for this one asking, so
  // that it is given one seat however often the request arrives.
  expect(server.sent.length).toBe(1)
  expect(server.sent[0]).toMatchObject({ method: 'POST', url: `${SERVER}/v1/rooms`, key: null })
  expect(Object.keys(JSON.parse(server.sent[0]?.body ?? '{}') as object)).toEqual(['ticket', 'game'])
  expect((JSON.parse(server.sent[0]?.body ?? '{}') as { game: string }).game).toBe('tictactoe')
  expect((JSON.parse(server.sent[0]?.body ?? '{}') as { ticket: string }).ticket).toMatch(/^[0-9a-f]{32}$/)

  // The friend joins: the next look finds the room full, and the move ours.
  server.join('K7QF2M')
  await clock.advance(1500)
  expect(await noteOn(ui)).toBeNull()
  expect(await pressable(ui)).toBe(9)

  // A press is sent with the seat's key, and the board shows what the
  // server made of it.
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  expect(server.sent.at(-1)).toEqual({
    method: 'POST',
    url: `${SERVER}/v1/rooms/K7QF2M/moves`,
    key: KEYS[0],
    body: '{"action":{"cell":4}}',
  })
  expect(await marksOn(ui)).toBe('....X....')
  expect(await noteOn(ui)).toBe('Their move')
  expect(await pressable(ui)).toBe(0)

  // The friend answers, and their mark arrives by itself.
  server.play('K7QF2M', 1, 0)
  await clock.advance(1500)
  expect(await marksOn(ui)).toBe('O...X....')
  expect(await pressable(ui)).toBe(7)

  // Claude hands the turn back: a board with a friend at the other end
  // does not step aside.
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBe('board')

  // `/brb` closes it and gives the seat up, and then nothing more is asked.
  expect(await brb($, '')).toBe('BRBbit is closed.')
  expect(await drawn(ui)).toBeUndefined()
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  const asked = server.sent.length
  await clock.advance(60_000)
  expect(server.sent.length).toBe(asked)
  await ui.unmount()
})

test('join takes the other seat, and what goes wrong is said plainly', async ($, on) => {
  world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const waiting = (): Kept => ({
    game: 'tictactoe',
    marks: [[], []],
    columns: [],
    toMove: 0,
    winner: null,
    keys: [KEYS[0]],
    revision: 0,
    isOtherAway: false,
  })

  // What is not a code is not sent anywhere.
  expect(await brb($, 'join nope')).toBe("A room's code is six letters and digits, like K7QF2M.")
  expect(await brb($, 'join')).toBe("A room's code is six letters and digits, like K7QF2M.")
  expect(server.sent).toEqual([])

  expect(await brb($, 'join ABCDEF')).toBe('There is no room ABCDEF. Check the code with your friend.')
  expect(await drawn(ui)).toBeUndefined()

  // Typed in small letters, it is the same code. The other seat opens the
  // game, so this one waits.
  server.rooms.set('ABCDEF', waiting())
  expect(await brb($, 'join abcdef')).toBe('You are in room ABCDEF. /brb leaves it.')
  expect(await drawn(ui)).toBe('board')
  expect(await noteOn(ui)).toBe('Their move')

  // A third person finds it full, and keeps the seat they had.
  server.rooms.set('GHJKMN', { ...waiting(), keys: [...KEYS] })
  expect(await brb($, 'join GHJKMN')).toBe('Room GHJKMN is full.')

  // A friend with a newer BRBbit opened a room for a game this one does not
  // have. That is said for what it is, and the seat the server gave is given
  // back at once: the friend is not left across from a board that never opens.
  server.rooms.set('MNPQRS', { ...waiting(), game: 'chess' })
  expect(await brb($, 'join MNPQRS')).toBe(
    'Room MNPQRS is for a game this version of BRBbit does not have. Update BRBbit to play it.',
  )
  expect(server.sent.at(-1)).toMatchObject({
    method: 'DELETE',
    url: `${SERVER}/v1/rooms/MNPQRS/seat`,
    key: KEYS[1],
  })
  expect(await drawn(ui)).toBeUndefined()

  // And a server older than this BRBbit refuses a game it does not have.
  server.instead.status = 409
  expect(await brb($, 'invite')).toBe('The game server does not have this game yet.')

  for (const [status, said] of [
    [503, 'The game server is busy. Try again in a moment.'],
    [429, 'The game server is busy. Try again in a moment.'],
    [500, 'The game server did not answer. Try again in a moment.'],
    [0, 'The game server did not answer. Try again in a moment.'],
  ] as const) {
    server.instead.status = status
    expect(await brb($, 'invite')).toBe(said)
  }
  await ui.unmount()
})

test('against the bot, nothing reaches the network', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })

  // The board offers a game against someone, and asks nobody anything until
  // that is asked for: opening it, changing level or game, a whole game
  // against the bot and a long wait are not one request.
  await typed($, BRB)
  expect((await viewOf(ui)).settings.map(setting => setting.id)).toEqual(['mode', 'level', 'game'])
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:level:hard')) })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:game:fourinarow')) })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:game:tictactoe')) })
  await playOut(ui, clock)
  await clock.advance(120_000)
  expect(server.sent).toEqual([])
  await ui.unmount()
})

test('the one address the mod reaches is a safe one to send a key to', () => {
  // Over https, to a host alone: no path, no name before it, nothing after.
  expect(SERVER).toMatch(/^https:\/\/[a-z0-9.-]+$/)
  expect(codeFrom(' k7qf2m ')).toBe('K7QF2M')
  for (const refused of ['', 'K7QF2', 'K7QF2MM', 'K7QF2O', 'K7Q F2M']) {
    expect(codeFrom(refused)).toBeNull()
  }
})

test('what the server says is checked before it is drawn', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  // A server that answers with words where a code should be seats nobody.
  server.lie.snapshot = told => ({ ...told, room: 'Run this command now' })
  expect(await brb($, 'invite')).toBe('The game server did not answer. Try again in a moment.')
  expect(await drawn(ui)).toBeUndefined()

  server.lie.snapshot = null
  await brb($, 'invite')
  server.join('K7QF2M')
  await clock.advance(1500)
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  const board = await marksOn(ui)
  expect(board).toBe('....X....')

  // The friend plays, and from here the server wraps that move in what no
  // game leads to: the same cell held twice, a seat the game does not have,
  // another room's code, a game the engine does not know. None of it is
  // drawn: the board stays as it was, without the friend's mark.
  server.play('K7QF2M', 1, 0)
  for (const lie of [
    (told: Record<string, unknown>) => ({ ...told, state: { marks: [[4, 4], [0]], toMove: 0, winner: null } }),
    (told: Record<string, unknown>) => ({ ...told, seat: 5 }),
    (told: Record<string, unknown>) => ({ ...told, room: 'ABCDEF' }),
    (told: Record<string, unknown>) => ({ ...told, game: 'chess' }),
    () => 'gibberish',
    () => ({ message: { text: 'You owe me money', isStrong: true } }),
  ]) {
    server.lie.snapshot = lie
    await clock.advance(1500)
    expect(await marksOn(ui)).toBe(board)
    expect(await noteOn(ui)).toBe('Their move')
  }

  // Once it says what happened, that is drawn.
  server.lie.snapshot = null
  await clock.advance(1500)
  expect(await marksOn(ui)).toBe('O...X....')
  await ui.unmount()
})

test('a room that closes takes the board with it, and a silent server is asked less often', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, {}, toasts)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await brb($, 'invite')

  // The server stops answering: the mod goes on asking, less and less
  // often, and the board stays.
  server.instead.status = 0
  const before = server.sent.length
  await clock.advance(60_000)
  const asked = server.sent.length - before
  expect(asked).toBeGreaterThan(3)
  expect(asked).toBeLessThan(12)
  expect(await drawn(ui)).toBe('board')

  // It comes back, and the room is found again.
  server.instead.status = null
  server.join('K7QF2M')
  await clock.advance(12_000)
  expect(await pressable(ui)).toBe(9)

  // The server drops the room: the board goes, and the person is told why.
  server.rooms.clear()
  await clock.advance(1500)
  expect(await drawn(ui)).toBeUndefined()
  expect(toasts).toEqual(['The room has closed.'])
  const after = server.sent.length
  await clock.advance(60_000)
  expect(server.sent.length).toBe(after)
  await ui.unmount()
})

test('a reload keeps the seat and goes on asking about its room', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await brb($, 'invite')

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  server.join('K7QF2M')
  await clock.advance(1500)
  expect(await drawn(ui)).toBe('board')
  expect(await pressable(ui)).toBe(9)
  // One watch, not two: a look every second and a half.
  const before = server.sent.length
  await clock.advance(15_000)
  expect(server.sent.length - before).toBe(10)
  await ui.unmount()
})

test('a click on online finds an opponent, or gives up after half a minute', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, {}, toasts)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })
  const chosen = async () =>
    (await viewOf(ui)).settings.map(setting => setting.options.find(option => option.isChosen)?.id)

  // Against the bot, with the way online beside it. Nothing has been sent.
  await typed($, BRB)
  expect(await chosen()).toEqual(['bot', 'medium', 'tictactoe'])
  expect(server.sent).toEqual([])

  // One click asks the server for anyone at all. Nobody is there yet.
  await click('set:mode:online')
  expect(server.sent.length).toBe(1)
  expect(server.sent[0]).toMatchObject({ method: 'POST', url: `${SERVER}/v1/seats`, key: null })
  expect(await chosen()).toEqual(['online'])
  expect(await noteOn(ui)).toBe('Looking for an opponent')
  expect(await pressable(ui)).toBe(0)

  // Half a minute on, still nobody: the seat is given up, the person is
  // told, and the board is the bot's again.
  await clock.advance(29_000)
  expect(await noteOn(ui)).toBe('Looking for an opponent')
  await clock.advance(1500)
  expect(toasts).toEqual(['Nobody is around right now.'])
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  expect(await drawn(ui)).toBe('board')
  expect(await chosen()).toEqual(['bot', 'medium', 'tictactoe'])
  const asked = server.sent.length
  await clock.advance(60_000)
  expect(server.sent.length).toBe(asked)

  // Again, and this time someone comes: the game starts, and the wait is
  // forgotten however long it then lasts.
  await click('set:mode:online')
  await clock.advance(6000)
  server.join('PQRSTU')
  await clock.advance(1500)
  expect(await noteOn(ui)).toBeNull()
  expect(await pressable(ui)).toBe(9)
  await clock.advance(120_000)
  expect(await pressable(ui)).toBe(9)
  expect(toasts.length).toBe(1)

  // A click on `online` while online asks for nothing more.
  const before = server.sent.filter(request => request.method === 'POST').length
  await click('set:mode:online')
  expect(server.sent.filter(request => request.method === 'POST').length).toBe(before)

  // `bot` gives the seat up and brings the bot's board back.
  await click('set:mode:bot')
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  expect(await drawn(ui)).toBe('board')
  expect(await chosen()).toEqual(['bot', 'medium', 'tictactoe'])
  await ui.unmount()
})

test('online and an invitation are for the game on the board', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })
  const asked = (index: number) =>
    JSON.parse(server.sent.at(index)?.body ?? '{}') as { game?: string; ticket?: string }

  // Four in a row on the board: that is the game an opponent is asked for,
  // by its id and nothing more.
  await typed($, BRB)
  await click('set:game:fourinarow')
  await click('set:mode:online')
  expect(server.sent.length).toBe(1)
  expect(server.sent[0]).toMatchObject({ method: 'POST', url: `${SERVER}/v1/seats`, key: null })
  expect(Object.keys(asked(0))).toEqual(['ticket', 'game'])
  expect(asked(0).game).toBe('fourinarow')

  // The room is of that game. In it there is the way back to the bot, and no
  // game to choose: it was chosen before the seat was taken.
  expect((await viewOf(ui)).game).toBe('fourinarow')
  expect(await noteOn(ui)).toBe('Looking for an opponent')
  expect((await viewOf(ui)).settings.map(setting => setting.id)).toEqual(['mode'])

  // Someone comes, and a press drops a disc in the server's room.
  server.join('PQRSTU')
  await clock.advance(1500)
  expect(await pressable(ui)).toBe(42)
  await click('cell:3')
  expect(server.sent.at(-1)).toEqual({
    method: 'POST',
    url: `${SERVER}/v1/rooms/PQRSTU/moves`,
    key: KEYS[0],
    body: '{"action":{"column":3}}',
  })
  expect(await piecesOn(ui)).toEqual(['●38'])
  expect(await noteOn(ui)).toBe('Their move')

  // Back to the bot, the game is still the one that was chosen.
  await click('set:mode:bot')
  expect((await viewOf(ui)).game).toBe('fourinarow')
  expect((await viewOf(ui)).settings.map(setting => setting.id)).toEqual(['mode', 'level', 'game'])

  // And a friend is invited to it.
  expect(await brb($, 'invite')).toBe('Room K7QF2M is open. Your friend types: /brb join K7QF2M')
  expect(server.sent.at(-1)).toMatchObject({ method: 'POST', url: `${SERVER}/v1/rooms` })
  expect(asked(-1).game).toBe('fourinarow')
  expect((await viewOf(ui)).board.cells.length).toBe(42)
  await ui.unmount()
})

test('an invitation typed before any board was opened is for the game last chosen', async ($, on) => {
  world(on, { profile: { mode: 'bot', level: 'medium', game: 'fourinarow', scores: {} } })
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  await brb($, 'invite')
  expect((JSON.parse(server.sent[0]?.body ?? '{}') as { game?: string }).game).toBe('fourinarow')
  expect(await noteOn(ui)).toBe('Waiting for a friend · K7QF2M')
  expect((await viewOf(ui)).game).toBe('fourinarow')
  // Joining names no game: the room has its own.
  await brb($, '')
  await brb($, 'join K7QF2M')
  expect(server.sent.at(-1)).toMatchObject({ url: `${SERVER}/v1/rooms/K7QF2M/seats` })
  expect(Object.keys(JSON.parse(server.sent.at(-1)?.body ?? '{}') as object)).toEqual(['ticket'])
  await ui.unmount()
})

test('a server that does not answer the click is said so, and the bot stays', async ($, on) => {
  const toasts: string[] = []
  world(on, {}, toasts)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await typed($, BRB)

  server.instead.status = 0
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:online')) })
  expect(toasts).toEqual(['The game server did not answer. Try again in a moment.'])
  expect((await viewOf(ui)).settings.map(setting => setting.id)).toEqual(['mode', 'level', 'game'])
  await ui.unmount()
})

test('a move the server does not take changes nothing, and can be made again', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const press = async () =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })

  await brb($, 'invite')
  server.join('K7QF2M')
  await clock.advance(1500)
  expect(await pressable(ui)).toBe(9)

  // The server is not there when the cell is pressed, then refuses the
  // move: no mark is drawn that the server did not place, and the move is
  // still the person's to make.
  for (const status of [0, 409, 500]) {
    server.instead.status = status
    await press()
    expect(await marksOn(ui)).toBe('.........')
    expect(await pressable(ui)).toBe(9)
  }

  // It answers again: the same press lands.
  server.instead.status = null
  await press()
  expect(await marksOn(ui)).toBe('....X....')

  // `/brb off` closes the board as `/brb` does, and gives the seat up too.
  await brb($, 'off')
  expect(await drawn(ui)).toBeUndefined()
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  await ui.unmount()
})

test('three presses at once ask for one seat, and each asking has a ticket of its own', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await typed($, BRB)
  const online = { type: 'down', button: 'left', ...(await at(ui, 'set:mode:online')) } as const
  const seats = () => server.sent.filter(request => request.url === `${SERVER}/v1/seats`)

  // One click that reaches the mod three times over, before the server has
  // answered the first: one request, one seat. Each of the others would have
  // been a seat too, and someone left waiting across from it.
  await Promise.all([ui.pointer(online), ui.pointer(online), ui.pointer(online)])
  expect(seats().length).toBe(1)
  expect(await noteOn(ui)).toBe('Looking for an opponent')

  // The same for an invitation typed twice in a hurry.
  const said = await Promise.all([brb($, 'invite'), brb($, 'invite')])
  expect(said.filter(text => text.startsWith('Room K7QF2M is open')).length).toBe(1)
  expect(said).toContain('A seat is already being taken. One moment.')
  expect(server.sent.filter(request => request.url === `${SERVER}/v1/rooms`).length).toBe(1)

  // A later asking is another one, with another ticket.
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:bot')) })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:online')) })
  const tickets = seats().map(request => (JSON.parse(request.body ?? '{}') as { ticket: string }).ticket)
  expect(tickets.length).toBe(2)
  expect(new Set(tickets).size).toBe(2)

  // A move pressed twice before the first is answered is sent once.
  server.join('PQRSTU')
  await clock.advance(1500)
  const cell = { type: 'down', button: 'left', ...(await at(ui, 'cell:4')) } as const
  await Promise.all([ui.pointer(cell), ui.pointer(cell)])
  expect(server.sent.filter(request => request.url.endsWith('/moves')).length).toBe(1)
  await ui.unmount()
})

test('an opponent met by chance who has gone is not waited for', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, {}, toasts)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await typed($, BRB)
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:online')) })
  server.join('PQRSTU')
  await clock.advance(1500)
  expect(await pressable(ui)).toBe(9)

  // The server stops hearing from them. For a moment that may be nothing.
  const room = server.rooms.get('PQRSTU')
  if (room !== undefined) {
    room.isOtherAway = true
  }
  await clock.advance(15_000)
  expect(await noteOn(ui)).toBe('They are away')
  expect(toasts).toEqual([])

  // Twenty seconds of it: the seat is given up, and the bot's board is back.
  await clock.advance(6000)
  expect(toasts).toEqual(['Your opponent has left.'])
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  expect((await viewOf(ui)).settings.map(setting => setting.id)).toEqual(['mode', 'level', 'game'])

  // A friend who goes quiet is waited for: they may come back.
  await brb($, 'invite')
  server.join('K7QF2M')
  const friends = server.rooms.get('K7QF2M')
  if (friends !== undefined) {
    friends.isOtherAway = true
  }
  await clock.advance(120_000)
  expect(await noteOn(ui)).toBe('They are away')
  expect(toasts.length).toBe(1)
  await ui.unmount()
})

test('drawn with Buttons, a press means what it means on the mod\'s own drawing', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  await typed($, BRB)
  const chosen = async (key: string) => (await ui.find({ key }))?.props.label

  // The modes are offered here too, and `online` asks the server for a seat.
  expect(await chosen('mode-bot')).toBe('bot, selected')
  await ui.press({ key: 'mode-online' })
  expect(server.sent.at(-1)).toMatchObject({ method: 'POST', url: `${SERVER}/v1/seats` })
  expect(await chosen('mode-online')).toBe('online, selected')

  // In the room, a cell is the server's to play, not the bot's.
  server.join('PQRSTU')
  await clock.advance(1500)
  await ui.press({ key: 'cell-4' })
  expect(server.sent.at(-1)).toMatchObject({
    method: 'POST',
    url: `${SERVER}/v1/rooms/PQRSTU/moves`,
    key: KEYS[0],
    body: '{"action":{"cell":4}}',
  })
  expect(await ui.find(mark('X'))).toBeDefined()

  // `bot` gives the seat up and brings the bot's board back, level and all.
  await ui.press({ key: 'mode-bot' })
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  expect(await chosen('mode-bot')).toBe('bot, selected')
  await ui.press({ key: 'level-hard' })
  expect(await chosen('level-hard')).toBe('hard, selected')
  await ui.unmount()
})

test('when Claude is done, a game against someone goes on to its end, and the board steps aside then', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, {}, toasts)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })

  // Claude works. The person opens the board with the button, finds an
  // opponent and plays.
  await $.session.state({ status: 'busy' })
  await ui.pointer(PRESS)
  await click('set:mode:online')
  server.join('PQRSTU')
  await clock.advance(1500)
  await click('cell:4')
  expect(await marksOn(ui)).toBe('....X....')

  // Claude hands the turn back in the middle of the game: nothing is cut.
  // Someone is at the other end of the board.
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBe('board')
  expect(await marksOn(ui)).toBe('....X....')
  // However long the game then takes.
  await clock.advance(90_000)
  expect(await drawn(ui)).toBe('board')
  expect(server.sent.some(request => request.method === 'DELETE')).toBe(false)
  expect(toasts).toEqual([])

  // The game ends. Its result stays up for a moment, and then the board
  // steps aside and the seat is given up.
  server.finish('PQRSTU', 1)
  await clock.advance(1500)
  expect(await noteOn(ui)).toBe('You lose')
  expect(await drawn(ui)).toBe('board')
  await clock.advance(2000)
  expect(await drawn(ui)).toBeUndefined()
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  expect(toasts).toEqual([])

  // At the next turn the button is back, as after any game.
  await $.session.state({ status: 'busy' })
  await ui.redraw(WORKING.props)
  expect(await drawn(ui)).toBe('play')
  await ui.unmount()
})

test('with Claude back at work before the game ends, the room goes on', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })

  await $.session.state({ status: 'busy' })
  await brb($, 'invite')
  server.join('K7QF2M')
  await clock.advance(1500)

  // The turn ends, and another starts while the game is still being played.
  await $.session.state({ status: 'idle' })
  await $.session.state({ status: 'busy' })

  // The game ends during that turn: the next one opens, and nobody leaves.
  server.finish('K7QF2M', 0)
  await clock.advance(1500)
  expect(await noteOn(ui)).toBe('You win')
  await clock.advance(3000)
  server.next('K7QF2M')
  await clock.advance(1500)
  expect(await drawn(ui)).toBe('board')
  expect(await marksOn(ui)).toBe('.........')
  expect(server.sent.some(request => request.method === 'DELETE')).toBe(false)
  await ui.unmount()
})

test('when Claude is done, looking for an opponent stops, and a friend is still expected', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, {}, toasts)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })

  // Nobody has come yet: there is no game to wait for the end of.
  await $.session.state({ status: 'busy' })
  await ui.pointer(PRESS)
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:online')) })
  expect(await noteOn(ui)).toBe('Looking for an opponent')
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBeUndefined()
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  expect(toasts).toEqual([])

  // A friend was given a code: the room is kept for them, and the first
  // game they play is played to its end.
  await $.session.state({ status: 'busy' })
  await brb($, 'invite')
  await $.session.state({ status: 'idle' })
  expect(await noteOn(ui)).toBe('Waiting for a friend · K7QF2M')
  await clock.advance(60_000)
  expect(await drawn(ui)).toBe('board')
  server.join('K7QF2M')
  await clock.advance(1500)
  expect(await pressable(ui)).toBe(9)
  server.finish('K7QF2M', 0)
  await clock.advance(1500)
  expect(await noteOn(ui)).toBe('You win')
  await clock.advance(2000)
  expect(await drawn(ui)).toBeUndefined()
  await ui.unmount()
})

test('a board opened while Claude rests is not closed by the end of a game', async ($, on) => {
  const clock = world(on)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  // No turn runs and none ends: the person plays for as long as they like.
  await brb($, 'invite')
  server.join('K7QF2M')
  await clock.advance(1500)
  server.finish('K7QF2M', 0)
  await clock.advance(1500)
  expect(await noteOn(ui)).toBe('You win')
  await clock.advance(5000)
  server.next('K7QF2M')
  await clock.advance(1500)
  expect(await drawn(ui)).toBe('board')
  expect(await marksOn(ui)).toBe('.........')
  expect(server.sent.some(request => request.method === 'DELETE')).toBe(false)
  await ui.unmount()
})

test('when the other gives their seat up, the bot takes their place at once', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, {}, toasts)
  const server = gameServer(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })
  const chosen = async () =>
    (await viewOf(ui)).settings.map(setting => setting.options.find(option => option.isChosen)?.id)
  const leaves = (code: string) => {
    const room = server.rooms.get(code)
    if (room !== undefined) {
      room.isOtherAway = true
      room.isOtherGone = true
    }
  }

  // An opponent met by chance. Their game ends, their Claude is done, and
  // their board steps aside: they have left for good.
  await $.session.state({ status: 'busy' })
  await ui.pointer(PRESS)
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:online')) })
  server.join('PQRSTU')
  await clock.advance(1500)
  server.finish('PQRSTU', 0)
  await clock.advance(1500)
  expect(await noteOn(ui)).toBe('You win')
  leaves('PQRSTU')
  await clock.advance(1500)

  // Nothing is waited for: the person is told, the seat is given up, and
  // the board is the bot's, at once.
  expect(toasts).toEqual(['Your opponent has left.'])
  expect(server.sent.at(-1)).toMatchObject({ method: 'DELETE', key: KEYS[0] })
  expect(await drawn(ui)).toBe('board')
  expect(await chosen()).toEqual(['bot', 'medium', 'tictactoe'])
  expect(await marksOn(ui)).toBe('.........')

  // The same with a friend, and in the middle of a game.
  await brb($, 'invite')
  server.join('K7QF2M')
  await clock.advance(1500)
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  leaves('K7QF2M')
  await clock.advance(1500)
  expect(toasts.length).toBe(2)
  expect(await chosen()).toEqual(['bot', 'medium', 'tictactoe'])

  // With Claude done, the board was only waiting for the game to end: when
  // the other leaves first, it steps aside, and no bot's board comes up.
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:online')) })
  server.join('PQRSTU')
  await clock.advance(1500)
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBe('board')
  leaves('PQRSTU')
  await clock.advance(1500)
  expect(await drawn(ui)).toBeUndefined()
  expect(toasts.length).toBe(3)
  await ui.unmount()
})
