// Where everything stands in the board the mod draws itself: rows of text
// runs, each knowing what a press on it means. `board.tsx` draws them and
// asks which one the pointer is on; the tests ask where to point.

import type { Board, Ghost, MatchView } from './protocol'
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

/**
 * Whether a board is drawn with a rule between its rows, as it always is
 * between its columns. A rule a row doubles the height: three rows of cells
 * take seven lines above the prompt, and six would take thirteen. A taller
 * board keeps the rules between its columns alone, a line a row, which is
 * also how a board reads where a piece falls down its column.
 */
export const hasRowRules = (board: Board) => board.rows <= 3

/** The cell a first arrow key lands on: the middle of the board. */
export const middleOf = (board: Board) =>
  Math.floor(board.rows / 2) * board.cols + Math.floor(board.cols / 2)

// The middle cell is closed by lines on four sides: from one line's middle to
// the next it spans four columns and two rows. An edge cell has no line on its
// open side, so the lines run half a cell past it instead, which gives it the
// same span: a half-length stroke at each end of a rule, and a row of
// half-height strokes above and below the board. Those strokes stand on a
// board with no rule between its rows too: its columns run past its first
// and last rows by as much.
const ruleOf = (cols: number) => `╶${Array.from({ length: cols }, () => '───').join('┼')}╴`

const stubsOf = (cols: number, stroke: string) =>
  `    ${Array.from({ length: cols - 1 }, () => stroke).join('   ')}    `

/**
 * What a press on the cell aimed at would place, and where: on that cell, or
 * on another, as a disc falls to the foot of its column. Nothing where no
 * cell is aimed at, or a press on it would do nothing.
 */
const hintOf = (view: MatchView, aim: Aim): Ghost | null => {
  const pointed = aim.hover?.startsWith('cell:') ? Number(aim.hover.slice('cell:'.length)) : null
  const aimed = aim.cursor ?? pointed
  const cell = aimed === null ? undefined : view.board.cells[aimed]

  return cell !== undefined && cell.action !== null ? cell.ghost : null
}

const cellOf = (view: MatchView, index: number, aim: Aim, hint: Ghost | null): Part[] => {
  const { cells, cols } = view.board
  const cell = cells[index]
  const column = index % cols
  const id = cell !== undefined && cell.action !== null ? `cell:${index}` : undefined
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
  } else if (hint !== null && hint.at === index) {
    // Where a press on the cell aimed at would place its mark: lighter than
    // a mark that stands and stronger than one about to leave.
    core = { text: ` ${hint.glyph} `, color: toneOf(hint.tone) }
  }

  // An edge cell is a column wider on its open side.
  return [
    ...(column === 0 ? [{ text: ' ', id }] : []),
    { ...core, id },
    ...(column === cols - 1 ? [{ text: ' ', id }] : []),
  ]
}

/** The board's lines, and which of them are its first and last rows of cells. */
const boardOf = (view: MatchView, aim: Aim): { lines: Part[][]; first: number; last: number } => {
  const { cells, cols } = view.board
  const hint = hintOf(view, aim)
  const isRuledByRow = hasRowRules(view.board)
  const lines: Part[][] = [[{ text: stubsOf(cols, '╷'), isDim: true }]]
  const first = lines.length
  let last = first

  for (let start = 0; start < cells.length; start += cols) {
    if (isRuledByRow && start > 0) {
      lines.push([{ text: ruleOf(cols), isDim: true }])
    }
    const line: Part[] = []
    for (let column = 0; column < cols; column += 1) {
      if (column > 0) {
        line.push({ text: '│', isDim: true })
      }
      line.push(...cellOf(view, start + column, aim, hint))
    }
    last = lines.length
    lines.push(line)
  }
  lines.push([{ text: stubsOf(cols, '╵'), isDim: true }])

  return { lines, first, last }
}

/**
 * The settings as rows of words beside the cells, from the first row of
 * them down, and the message beside the last.
 */
const sideOf = (
  view: MatchView,
  hover: string | null,
  rows: number,
  first: number,
  last: number,
): Part[][] => {
  const side: Part[][] = Array.from({ length: rows }, () => [])

  view.settings.slice(0, last - first).forEach((setting, row) => {
    side[first + row] = setting.options.flatMap((option, index) => {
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
  if (view.message !== null) {
    side[last] = [
      { text: view.message.text, isBold: view.message.isStrong, isDim: !view.message.isStrong },
    ]
  }

  return side
}

/** Every row of the drawing, the board first and the settings beside it. */
export function layoutOf(view: MatchView, aim: Aim): Part[][] {
  const { lines, first, last } = boardOf(view, aim)
  const side = sideOf(view, aim.hover, lines.length, first, last)

  return lines.map((line, row) => [...line, { text: ' '.repeat(GAP) }, ...(side[row] ?? [])])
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
