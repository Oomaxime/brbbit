// The board as a region this mod draws and hit-tests itself, in the band
// above the prompt.
//
// Drawing it here, and not with Buttons, decides what the pointer shows: the
// mark a press would place, on the cell it would stand on, which is the cell
// under the pointer or the foot of its column. A Button can only invert its
// label, which reads as a white bar across the cell. It also lets the edge
// cells span what the middle one does.
//
// It runs on the drawing thread, apart from the hooks module, and knows only
// its props: the view the engine answered. A press is posted to the hooks
// module by the id of the part pressed (`cell:4`, `set:level:hard`), and the
// hooks module asks the engine what follows.

import type { ClientModule } from 'claude-code'

import { layoutOf, middleOf, partAt } from './layout'
import type { Aim } from './layout'
import type { MatchView } from './protocol'

const Board: ClientModule<MatchView, Aim> = (view, surface) => {
  const { Box, Text } = surface.elements
  const aim = surface.state ?? { hover: null, cursor: null }
  const lines = layoutOf(view, aim)

  surface.onPointer(event => {
    const target = event.type === 'leave' ? null : partAt(lines, event.x, event.y)

    if (event.type === 'down' && event.button === 'left' && target !== null) {
      surface.post({ press: target })
    }
    // The pointer takes over from the arrow keys.
    if (target !== aim.hover || aim.cursor !== null) {
      surface.setState({ hover: target, cursor: null })
    }
  })

  // Keys reach the board once a click has given it the focus: the arrows
  // move over the cells, Enter or Space plays the one they are on, and on a
  // board of nine cells or fewer a digit plays its cell, 1 at the top left.
  surface.onKey(event => {
    const { cells, cols } = view.board
    const from = aim.cursor ?? middleOf(view.board)
    const steps: Record<string, number> = { left: -1, right: 1, up: -cols, down: cols }
    const step = steps[event.key]
    const play = (index: number) => {
      if (cells[index]?.action != null) {
        surface.post({ press: `cell:${index}` })
      }
    }

    if (step !== undefined) {
      const to = aim.cursor === null ? from : from + step
      const staysInRow = Math.abs(step) !== 1 || Math.floor(to / cols) === Math.floor(from / cols)

      if (to >= 0 && to < cells.length && staysInRow) {
        surface.setState({ hover: null, cursor: to })
      }
    } else if (event.key === 'return' || event.key === ' ') {
      if (aim.cursor !== null) {
        play(aim.cursor)
      }
    } else if (cells.length <= 9 && /^[1-9]$/.test(event.key)) {
      play(Number(event.key) - 1)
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
