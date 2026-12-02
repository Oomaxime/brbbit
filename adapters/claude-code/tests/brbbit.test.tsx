import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { layoutOf, whereIs } from '../hooks/layout'
import type { MatchView } from '../hooks/protocol'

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

// Nothing sits beneath the plugin in a test: these hooks stand for Claude
// Code. `claudeCode` is all of it but the store and the clock, which a few
// tests hold themselves.
// `toasts` collects what the mod says in passing.
const claudeCode = (on: On, toasts: string[] = []) => {
  on('command.register', () => ({ value: { command: 'brb' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => ({ status: e.status }))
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

/** The frog on the button: its parts in the green of the person's theme. */
const frogOf = async (ui: Button) =>
  (await ui.findAll({ in: 'play', type: 'Text' }))
    .filter(part => part.props.color === 'success')
    .map(part => part.text)
    .join('')

/** How many of the frog's eyes are open: an open one is the text's color behind its cell. */
const openEyes = async (ui: Button) =>
  (await ui.findAll({ in: 'play', type: 'Text' })).filter(part => part.props.backgroundColor === 'text').length

/** What the frog looks like at each step of its clock, for a while. */
const watch = async (ui: Button & { advance: (ms: number) => Promise<unknown> }, ms: number) => {
  const seen: string[] = []
  for (let at = 0; at < ms; at += 200) {
    await ui.advance(200)
    seen.push(await frogOf(ui))
  }

  return seen
}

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

/** A mark as either drawing shows it. */
const mark = (glyph: string) => ({ type: 'Text', text: new RegExp(`^ +${glyph} +$`) }) as const

test('/brb opens the board and /brb again closes it', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Client' })).toBeUndefined()

  await $.command.run(BRB)
  expect((await ui.find({ type: 'Client' }))?.key).toBe('board')
  // Every cell spans what the middle one does: the lines run half a cell
  // past the edge cells, sideways and, on a row of their own, up and down.
  expect((await ui.find({ in: 'board', type: 'Text', text: /┼/ }))?.text).toBe('╶───┼───┼───╴')
  expect((await ui.find({ in: 'board', type: 'Text', text: /╷/ }))?.text).toBe('    ╷   ╷    ')
  expect((await ui.find({ in: 'board', type: 'Text', text: /╵/ }))?.text).toBe('    ╵   ╵    ')

  await $.command.run(BRB)
  expect(await ui.find({ type: 'Client' })).toBeUndefined()
  await ui.unmount()
})

test('a click plays the cell, and the pointer shows the mark it would place', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run(BRB)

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
  await $.command.run(BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const drawn = async (glyph: string) => (await ui.find({ in: 'board', ...mark(glyph) }))?.props

  // The first arrow lands on the center; the mark it would place shows there.
  await ui.key({ key: 'down' })
  expect((await drawn('X'))?.bold).toBeFalsy()
  await ui.key({ key: 'return' })
  expect((await drawn('X'))?.bold).toBe(true)

  await clock.advance(1000)
  expect(await drawn('O')).toBeDefined()

  // Two players, so the next presses are not answered by a bot: `9` plays
  // the last cell of a fresh board. It is a new game, so O moves first.
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:local')) })
  await ui.key({ key: '9' })
  expect((await drawn('O'))?.bold).toBe(true)
  expect(await ui.find({ in: 'board', type: 'Text', text: /X to move/ })).toBeDefined()
  await ui.unmount()
})

test('opening by hand is always a new game', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run(BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  await clock.advance(1000)
  expect(await ui.find({ in: 'board', ...mark('X') })).toBeDefined()

  await $.command.run(BRB)
  await $.command.run(BRB)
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
  await $.command.run(BRB)
  await clock.advance(1000)
  expect(await drawn('O')).toBeUndefined()

  // The second is the bot's: it plays without waiting for you.
  await $.command.run(BRB)
  await $.command.run(BRB)
  await clock.advance(1000)
  expect((await drawn('O'))?.bold).toBe(true)
  expect(await drawn('X')).toBeUndefined()

  // The third is yours again.
  await $.command.run(BRB)
  await $.command.run(BRB)
  await clock.advance(1000)
  expect(await drawn('O')).toBeUndefined()
  await ui.unmount()
})

test('a finished game gives way to the next by itself', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run(BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const word = async (text: string) =>
    (await ui.find({ in: 'board', type: 'Text', text: new RegExp(`^${text}$`) }))?.props

  // Two players on one keyboard: no bot between the presses, and no level.
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:local')) })
  expect((await word('2 players'))?.bold).toBe(true)
  expect(await word('hard')).toBeUndefined()

  // This is the second game, so O moves first: it takes the top row while X
  // plays below.
  expect(await word('O to move')).toBeDefined()
  for (const cell of [0, 3, 1, 4, 2]) {
    await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, `cell:${cell}`)) })
    await clock.settle()
  }
  expect((await word('O wins'))?.bold).toBe(true)
  // The winning line is lit.
  expect((await ui.find({ in: 'board', ...mark('O') }))?.props.inverse).toBe(true)

  await clock.advance(3000)
  // A fresh board, and the first move has changed hands again: nothing
  // stands on it, and the cell still under the pointer shows the X a press
  // would place, not in bold.
  expect(await word('O wins')).toBeUndefined()
  expect(await word('X to move')).toBeDefined()
  expect(await ui.find({ in: 'board', ...mark('O') })).toBeUndefined()
  expect((await ui.find({ in: 'board', ...mark('X') }))?.props.bold).toBeFalsy()
  // The next game is in the mode the last one was played in.
  expect((await word('2 players'))?.bold).toBe(true)
  await ui.unmount()
})

test('a click on a word sets the level, and the mode already chosen changes nothing', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run(BRB)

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

  // `bot` is already chosen: a click on it does not start the game over.
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'set:mode:bot')) })
  expect(await ui.find({ in: 'board', ...mark('X') })).toBeDefined()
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

  // And the game opens between two players, as the last one was played.
  await $.command.run(BRB)
  const chosen = await ui.find({ in: 'board', type: 'Text', text: /^2 players$/ })
  expect(chosen?.props.bold).toBe(true)
  await ui.unmount()
})

test('nothing opens by itself: a button comes with the turn, and a press opens the board for that turn', async ($, on) => {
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
  expect((await ui.find({ type: 'Client' }))?.props).toMatchObject({ width: 13, height: 1 })
  // It reads as Claude Code's own buttons do, between brackets, and holds
  // the frog: green, its two eyes open.
  expect(await buttonOf(ui)).toBe('[ ▙▄▄▟ play ]')
  expect(await frogOf(ui)).toBe('▙▄▄▟')
  expect(await openEyes(ui)).toBe(2)

  // The press gives the button's place to the board.
  await ui.pointer(PRESS)
  expect(await drawn(ui)).toBe('board')
  await ui.pointer({ type: 'down', button: 'left', ...(await at(ui, 'cell:4')) })
  await clock.advance(1000)

  // Waiting on the person, for a permission say, is not being done.
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  expect(await drawn(ui)).toBe('board')

  // Claude hands the turn back: the board steps aside, and someone in the
  // middle of a game is told where it went.
  await ui.redraw(BAND.props)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBeUndefined()
  expect(toasts).toEqual(['Claude is done. Your game keeps its place.'])

  // The next turn offers the game again, and does not open it.
  await $.session.state({ status: 'busy' })
  await ui.redraw(WORKING.props)
  expect(await drawn(ui)).toBe('play')
  // Pressed, it is the game where it was left.
  await ui.pointer(PRESS)
  expect(tally(await marksOn(ui))).toBe('1 X, 1 O')
  await ui.unmount()
})

test('the frog blinks now and then, and keeps its eyes open when asked to', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })

  // Every four seconds its eyes shut for a moment, and nothing else moves.
  const seen = await watch(ui, 12000)
  expect(seen.filter(frog => frog === '█▄▄█').length).toBe(3)
  expect(seen.filter(frog => frog === '▙▄▄▟').length).toBe(57)
  expect(seen.indexOf('█▄▄█')).toBe(19)
  expect(await buttonOf(ui)).toBe('[ █▄▄█ play ]')
  expect(await openEyes(ui)).toBe(0)
  await ui.advance(200)
  expect(await buttonOf(ui)).toBe('[ ▙▄▄▟ play ]')
  expect(await openEyes(ui)).toBe(2)

  // With nobody looking it does not blink.
  await ui.setWindowFocused(false)
  expect(new Set(await watch(ui, 10000))).toEqual(new Set(['▙▄▄▟']))
  await ui.setWindowFocused(true)

  // Nor for someone who asked for less motion.
  await ui.setMotionReduced(true)
  expect(new Set(await watch(ui, 10000))).toEqual(new Set(['▙▄▄▟']))
  await ui.setMotionReduced(false)
  expect(await watch(ui, 4000)).toContain('█▄▄█')
  await ui.advance(200)

  // The brackets are dim at rest. Under the pointer they and the word stand out.
  expect((await ui.find({ in: 'play', type: 'Text', text: '[ ' }))?.props.dimColor).toBe(true)
  await ui.pointer({ type: 'move', x: 4, y: 0 })
  expect((await ui.find({ in: 'play', type: 'Text', text: ' play' }))?.props.bold).toBe(true)
  expect((await ui.find({ in: 'play', type: 'Text', text: '[ ' }))?.props.dimColor).toBe(false)
  await ui.pointer({ type: 'leave', x: 4, y: 0 })
  expect((await ui.find({ in: 'play', type: 'Text', text: ' play' }))?.props.bold).toBeFalsy()
  expect((await ui.find({ in: 'play', type: 'Text', text: ' ]' }))?.props.dimColor).toBe(true)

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

test('a board opened with /brb while Claude rests stays until the next turn is over', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await $.command.run(BRB)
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

test('/brb off takes the button away, and /brb still opens the board', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...BRB, args: 'off' })

  const ui = await $.ui.mount({ ...WORKING, surface: 'terminal' })
  await $.session.state({ status: 'busy' })
  expect(await drawn(ui)).toBeUndefined()

  // Opened with the command, it stays when Claude is done.
  await $.command.run(BRB)
  await $.session.state({ status: 'idle' })
  expect(await drawn(ui)).toBe('board')

  // `/brb` closes it, and `/brb on` brings the button back.
  await $.command.run(BRB)
  expect(await drawn(ui)).toBeUndefined()
  await $.command.run({ ...BRB, args: 'on' })
  expect(await drawn(ui)).toBe('play')

  // And `/brb` closes a board the button opened.
  await ui.pointer(PRESS)
  expect(await drawn(ui)).toBe('board')
  await $.command.run(BRB)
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
    expect((await ui.find({ key: 'play' }))?.text).toBe('▙▄▄▟ play')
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
  await $.command.run(BRB)

  for (const surface of ['vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect(await ui.find({ type: 'Client' })).toBeUndefined()
    expect(await ui.find({ key: 'cell-0' })).toBeDefined()
    expect((await ui.find({ key: 'level-medium' }))?.props.label).toBe('medium, selected')
    // No digit or letter typed by mistake plays a cell or changes a setting.
    for (const key of ['cell-0', 'level-easy', 'mode-bot', 'mode-local']) {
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

  // A terminal too narrow for the drawing falls back the same way.
  const narrow = await $.ui.mount({
    ...BAND,
    props: { ...BAND.props, bodyColumns: 30 },
    surface: 'terminal',
  })
  expect(await narrow.find({ type: 'Client' })).toBeUndefined()
  // A word of the settings, not a cell: the bot may have taken any cell.
  expect((await narrow.find({ key: 'mode-bot' }))?.type).toBe('Button')
  await narrow.unmount()
})

test('a survey takes the band back while it asks', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run(BRB)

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
  await $.command.run(BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })

  // Two players: O opens and takes the top row. The next game is 2.2 s away.
  await click('set:mode:local')
  for (const cell of [0, 3, 1, 4, 2]) {
    await click(`cell:${cell}`)
  }
  expect((await viewOf(ui)).isOver).toBe(true)

  // Half a second on, the person goes back to the bot: a new game, theirs to
  // open. They play, and the bot answers.
  await clock.advance(500)
  await click('set:mode:bot')
  expect(await marksOn(ui)).toBe('.........')
  await click('cell:4')
  await clock.advance(1000)
  const board = await marksOn(ui)
  expect(tally(board)).toBe('1 X, 1 O')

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
  await $.command.run(BRB)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const click = async (id: string) =>
    ui.pointer({ type: 'down', button: 'left', ...(await at(ui, id)) })

  // The person plays, then clicks the mode already chosen, which changes
  // nothing: the bot's move is still owed.
  await click('cell:4')
  await click('set:mode:bot')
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
  await $.command.run(BRB)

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
  await $.command.run(BRB)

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
