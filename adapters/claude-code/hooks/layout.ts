// Where everything stands in the board the mod draws itself: rows of text
// runs, each knowing what a press on it means. `board.tsx` draws them and
// asks which one the pointer is on; the tests ask where to point.

import type { MatchView } from './protocol'
import { toneOf } from './theme'

/** A run of text on one row, and what a press on it means, if anything. */
export type Part = {
  text: string
  id?: string
  color?: string
  isBold?: boolean
  isDim?: boolean
  isInverse?: boolean
  isUnderlined?: boolean
}

/** What a person is aiming at. */
export type Aim = {
  /** The id of the part under the pointer. */
  hover: string | null
  /** The cell the arrow keys have reached, once one was pressed. */
  cursor: number | null
}

/** Blank columns between the board and the settings. */
const GAP = 4

// The middle cell is closed by lines on four sides: from one line's middle to
// the next it spans four columns and two rows. An edge cell has no line on its
// open side, so the lines run half a cell past it instead, which gives it the
// same span: a half-length stroke at each end of a rule, and a row of
// half-height strokes above and below the board.
const ruleOf = (cols: number) => `╶${Array.from({ length: cols }, () => '───').join('┼')}╴`

const stubsOf = (cols: number, stroke: string) =>
  `    ${Array.from({ length: cols - 1 }, () => stroke).join('   ')}    `

const cellOf = (view: MatchView, index: number, aim: Aim): Part[] => {
  const { cells, cols } = view.board
  const cell = cells[index]
  const column = index % cols
  const id = cell !== undefined && cell.action !== null ? `cell:${index}` : undefined
  const isAimedAt = (id !== undefined && id === aim.hover) || index === aim.cursor
  let core: Part = { text: ' · ', isDim: true }

  if (cell !== undefined && cell.glyph !== '') {
    core = {
      text: ` ${cell.glyph} `,
      color: toneOf(cell.tone),
      isBold: !cell.dim,
      isDim: cell.dim,
      isInverse: cell.highlight,
      // The arrow keys can stand on a taken cell: show where they are.
      isUnderlined: index === aim.cursor,
    }
  } else if (cell?.ghost && id !== undefined && isAimedAt) {
    // Aimed at: the mark a press would place, lighter than a mark that
    // stands and stronger than one about to leave.
    core = { text: ` ${cell.ghost.glyph} `, color: toneOf(cell.ghost.tone) }
  }

  return [
    ...(column === 0 ? [{ text: ' ', id }] : []),
    { ...core, id },
    ...(column === cols - 1 ? [{ text: ' ', id }] : []),
  ]
}

const boardOf = (view: MatchView, aim: Aim): Part[][] => {
  const { cells, cols } = view.board
  const lines: Part[][] = [[{ text: stubsOf(cols, '╷'), isDim: true }]]

  for (let first = 0; first < cells.length; first += cols) {
    if (first > 0) {
      lines.push([{ text: ruleOf(cols), isDim: true }])
    }
    const line: Part[] = []
    for (let column = 0; column < cols; column += 1) {
      if (column > 0) {
        line.push({ text: '│', isDim: true })
      }
      line.push(...cellOf(view, first + column, aim))
    }
    lines.push(line)
  }
  lines.push([{ text: stubsOf(cols, '╵'), isDim: true }])

  return lines
}

/** The settings as rows of words beside the cells, and the message near the foot. */
const sideOf = (view: MatchView, hover: string | null, rows: number): Part[][] => {
  const side: Part[][] = Array.from({ length: rows }, () => [])

  // The first row of the board holds only strokes: the words start beside
  // the first row of cells.
  view.settings.slice(0, rows - 1).forEach((setting, row) => {
    side[row + 1] = setting.options.flatMap((option, index) => {
      const id = `set:${setting.id}:${option.id}`
      const word: Part = {
        text: option.word,
        id,
        isBold: option.isChosen,
        isDim: !option.isChosen && id !== hover,
        isUnderlined: !option.isChosen && id === hover,
      }

      return index > 0 ? [{ text: ' · ', isDim: true }, word] : [word]
    })
  })
  // Beside the last row of cells.
  if (view.message !== null && rows >= 2) {
    side[rows - 2] = [
      { text: view.message.text, isBold: view.message.isStrong, isDim: !view.message.isStrong },
    ]
  }

  return side
}

/** Every row of the drawing, the board first and the settings beside it. */
export function layoutOf(view: MatchView, aim: Aim): Part[][] {
  const board = boardOf(view, aim)
  const side = sideOf(view, aim.hover, board.length)

  return board.map((line, row) => [...line, { text: ' '.repeat(GAP) }, ...(side[row] ?? [])])
}

/** The id of the part at a column and row, or null where a press means nothing. */
export function partAt(lines: Part[][], x: number, y: number): string | null {
  let left = 0
  for (const part of lines[y] ?? []) {
    if (x >= left && x < left + part.text.length) {
      return part.id ?? null
    }
    left += part.text.length
  }

  return null
}

/** Where to point to press the part of this id: its middle column, and its row. */
export function whereIs(lines: Part[][], id: string): { x: number; y: number } {
  for (const [y, line] of lines.entries()) {
    let left = 0
    for (const part of line) {
      if (part.id === id && part.text.trim() !== '') {
        return { x: left + Math.floor(part.text.length / 2), y }
      }
      left += part.text.length
    }
  }

  throw new Error(`nothing in the drawing answers to ${id}`)
}

/** How many columns and rows the drawing takes for a board of this size. */
export function sizeOf(view: MatchView): { columns: number; rows: number } {
  const lines = layoutOf(view, { hover: null, cursor: null })
  const widest = Math.max(
    ...lines.map(line => line.reduce((width, part) => width + part.text.length, 0)),
  )

  return { columns: widest, rows: lines.length }
}
