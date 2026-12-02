// The board as a region this mod draws and hit-tests itself, in the band
// above the prompt.
//
// Drawing it here, and not with Buttons, decides what the pointer shows: the
// mark a press would place, in the cell it is over. A Button can only invert
// its label, which reads as a white bar across the cell. It also lets the
// edge cells be as wide as the middle one.
//
// It runs on the drawing thread, apart from the hooks module, and knows only
// its props. A press is posted to the hooks module, which plays it through
// the engine and hands back the next props.

import type { ClientModule } from 'claude-code'

import type { BoardProps } from '../types'

/** A run of text on one row, and what a press on it means, if anything. */
type Part = {
  text: string
  id?: string
  color?: string
  isBold?: boolean
  isDim?: boolean
  isInverse?: boolean
  isUnderlined?: boolean
}

type Local = {
  /** What the pointer is over. */
  hover: string | null
  /** The cell the arrow keys have reached, once one was pressed. */
  cursor: number | null
}

/** A color for each seat, from the person's theme. */
const TONES = ['claude', 'suggestion']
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

const cellOf = (props: BoardProps, index: number, local: Local): Part[] => {
  const cell = props.cells[index]
  const column = index % props.cols
  const id = cell?.canPress ? `cell:${index}` : undefined
  const isAimedAt = (id !== undefined && id === local.hover) || index === local.cursor
  let core: Part = { text: ' · ', isDim: true }

  if (cell !== undefined && cell.glyph !== '') {
    core = {
      text: ` ${cell.glyph} `,
      color: cell.tone === null ? undefined : TONES[cell.tone % TONES.length],
      isBold: !cell.isDim,
      isDim: cell.isDim,
      isInverse: cell.isLit,
      // The arrow keys can stand on a taken cell: show where they are.
      isUnderlined: index === local.cursor,
    }
  } else if (cell?.ghost && id !== undefined && isAimedAt) {
    // Aimed at: the mark a press would place, lighter than a mark that
    // stands and stronger than one about to leave.
    core = {
      text: ` ${cell.ghost.glyph} `,
      color: TONES[cell.ghost.tone % TONES.length],
    }
  }

  return [
    ...(column === 0 ? [{ text: ' ', id }] : []),
    { ...core, id },
    ...(column === props.cols - 1 ? [{ text: ' ', id }] : []),
  ]
}

const boardOf = (props: BoardProps, local: Local): Part[][] => {
  const lines: Part[][] = [[{ text: stubsOf(props.cols, '╷'), isDim: true }]]

  for (let first = 0; first < props.cells.length; first += props.cols) {
    if (first > 0) {
      lines.push([{ text: ruleOf(props.cols), isDim: true }])
    }
    const line: Part[] = []
    for (let column = 0; column < props.cols; column += 1) {
      if (column > 0) {
        line.push({ text: '│', isDim: true })
      }
      line.push(...cellOf(props, first + column, local))
    }
    lines.push(line)
  }
  lines.push([{ text: stubsOf(props.cols, '╵'), isDim: true }])

  return lines
}

/** The settings as rows of words beside the cells, and the message near the foot. */
const sideOf = (props: BoardProps, hover: string | null, rows: number): Part[][] => {
  const side: Part[][] = Array.from({ length: rows }, () => [])

  // The first row of the board holds only strokes: the words start beside
  // the first row of cells.
  props.settings.slice(0, rows - 1).forEach((options, row) => {
    side[row + 1] = options.flatMap((option, index) => {
      const id = `set:${option.id}`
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
  if (props.message !== null && rows >= 2) {
    side[rows - 2] = [{ text: props.message, isBold: props.isOver, isDim: !props.isOver }]
  }

  return side
}

const Board: ClientModule<BoardProps, Local> = (props, surface) => {
  const { Box, Text } = surface.elements
  const local = surface.state ?? { hover: null, cursor: null }
  const board = boardOf(props, local)
  const side = sideOf(props, local.hover, board.length)
  const lines = board.map((line, row) => [...line, { text: ' '.repeat(GAP) }, ...(side[row] ?? [])])

  const at = (x: number, y: number) => {
    let left = 0
    for (const part of lines[y] ?? []) {
      if (x >= left && x < left + part.text.length) {
        return part.id ?? null
      }
      left += part.text.length
    }

    return null
  }

  surface.onPointer(event => {
    const target = event.type === 'leave' ? null : at(event.x, event.y)

    if (event.type === 'down' && event.button === 'left' && target !== null) {
      surface.post({ press: target })
    }
    // The pointer takes over from the arrow keys.
    if (target !== local.hover || local.cursor !== null) {
      surface.setState({ hover: target, cursor: null })
    }
  })

  // Keys reach the board once a click has given it the focus: the arrows
  // move over the cells, Enter or Space plays the one they are on, and a
  // digit plays its cell, 1 at the top left.
  surface.onKey(event => {
    const { cols } = props
    const count = props.cells.length
    const from = local.cursor ?? Math.floor(count / 2)
    const steps: Record<string, number> = { left: -1, right: 1, up: -cols, down: cols }
    const step = steps[event.key]

    if (step !== undefined) {
      const to = local.cursor === null ? from : from + step
      const staysInRow = Math.abs(step) !== 1 || Math.floor(to / cols) === Math.floor(from / cols)

      if (to >= 0 && to < count && staysInRow) {
        surface.setState({ hover: null, cursor: to })
      }
    } else if (event.key === 'return' || event.key === ' ') {
      if (local.cursor !== null && props.cells[local.cursor]?.canPress) {
        surface.post({ press: `cell:${local.cursor}` })
      }
    } else if (/^[1-9]$/.test(event.key)) {
      const index = Number(event.key) - 1

      if (props.cells[index]?.canPress) {
        surface.post({ press: `cell:${index}` })
      }
    }
  })

  return (
    <Box flexDirection="column">
      {lines.map(line => (
        <Box>
          {line.map(part => (
            <Text
              color={part.color}
              bold={part.isBold}
              dimColor={part.isDim}
              inverse={part.isInverse}
              underline={part.isUnderlined}
            >
              {part.text}
            </Text>
          ))}
        </Box>
      ))}
    </Box>
  )
}

export default Board
