// The board as a region this mod draws and hit-tests itself, in the band
// above the prompt.
//
// It is also the one drawing that moves: a piece falls down a rack, a line
// just made blinks (`motion.ts`). A Button cannot.
//
// Drawing it here, and not with Buttons, decides what the pointer shows: the
// mark a press would place, on the cell it would stand on, which is the cell
// under the pointer or the foot of its column. A Button can only invert its
// label, which reads as a white bar across the cell. It also lets the edge
// cells span what the middle one does.
//
// It runs on the drawing thread, apart from the hooks module, and knows only
// its props, the view the engine answered, and what it kept of the view
// before. A press is posted to the hooks module by the id of the part pressed
// (`cell:4`, `set:level:hard`), and the hooks module asks the engine what
// follows.

import type { ClientModule } from 'claude-code'

import { layoutOf, middleOf, partAt } from './layout'
import type { Aim } from './layout'
import { FRAME_MS, STILL, follow, inMotion, step } from './motion'
import type { Motion } from './motion'
import type { MatchView } from './protocol'

/** What the drawing keeps from one call to the next. */
type Kept = { aim: Aim; motion: Motion }

const Board: ClientModule<MatchView, Kept> = (view, surface) => {
  const { Box, Text } = surface.elements
  const kept = surface.state ?? { aim: { hover: null, cursor: null }, motion: STILL }
  const motion = follow(kept.motion, view, surface.isMotionReduced)
  const now = motion === kept.motion ? kept : { ...kept, motion }
  const { aim } = now
  // Laid out as it shows, a falling piece where it has got to. What a press
  // means is the view's, and does not move.
  const lines = layoutOf(inMotion(view, motion), aim)

  if (surface.state === undefined) {
    // One clock for as long as the board is up: it moves what is in motion a
    // frame on, and does nothing the rest of the time.
    surface.every(FRAME_MS, () => {
      const current = surface.state

      if (current !== undefined) {
        const next = step(current.motion)

        if (next !== current.motion) {
          surface.setState({ ...current, motion: next })
        }
      }
    })
  }
  if (now !== surface.state) {
    surface.setState(now)
  }

  // The clock may have moved a piece since this call: the aim goes into what
  // is kept now, not into what was kept then.
  const aimAt = (next: Aim) => surface.setState({ ...(surface.state ?? now), aim: next })

  surface.onPointer(event => {
    const target = event.type === 'leave' ? null : partAt(lines, event.x, event.y)

    if (event.type === 'down' && event.button === 'left' && target !== null) {
      surface.post({ press: target })
    }
    // The pointer takes over from the arrow keys.
    if (target !== aim.hover || aim.cursor !== null) {
      aimAt({ hover: target, cursor: null })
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
        aimAt({ hover: null, cursor: to })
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
