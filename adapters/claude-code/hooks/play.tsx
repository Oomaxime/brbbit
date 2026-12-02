// The button that offers a game: one compact line in the band above the
// prompt, where the board will open, for as long as Claude works.
//
// Between the brackets Claude Code puts round its own buttons, it holds
// BRBbit's frog and the word `play`. The frog blinks now and then, which is
// all that moves. It says nothing of any one game: the same button will offer
// them all.
//
// It runs on the drawing thread, as `./board.tsx` does, and keeps its own
// clock: no hook runs for a blink. A click anywhere on it, or Enter once it
// has the focus, posts `play`; the hooks module opens the board.

import type { ClientModule } from 'claude-code'

import { CLOSING, EYE, FROG, FROG_BLINKING, OPENING, SKIN, WORD, partsOf } from './offer'

/** How long the eyes stay shut, which is also the clock's step. */
const STEP_MS = 200

/** How many steps from one blink to the next: four seconds. */
const STEPS_BETWEEN_BLINKS = 20

type Look = { isBlinking: boolean; isUnderPointer: boolean }

const AT_REST: Look = { isBlinking: false, isUnderPointer: false }

const Play: ClientModule<null, Look> = (_, surface) => {
  const { Box, Text } = surface.elements
  const look = surface.state ?? AT_REST

  // The clock is started once, on the first call. Setting the state at once
  // is what makes the next call see that it has been.
  if (surface.state === undefined) {
    let steps = 0

    surface.every(STEP_MS, () => {
      // With nobody looking, or less motion asked for, the eyes stay open.
      const isAwake = surface.isWindowFocused && !surface.isMotionReduced
      steps = isAwake ? steps + 1 : 0

      const isBlinking = isAwake && steps % STEPS_BETWEEN_BLINKS === 0
      const now = surface.state ?? AT_REST
      if (now.isBlinking !== isBlinking) {
        surface.setState({ ...now, isBlinking })
      }
    })
    surface.setState(AT_REST)
  }

  surface.onPointer(event => {
    if (event.type === 'down' && event.button === 'left') {
      surface.post({ press: 'play' })
    }
    if ((event.type !== 'leave') !== look.isUnderPointer) {
      surface.setState({ ...look, isUnderPointer: event.type !== 'leave' })
    }
  })

  surface.onKey(event => {
    if (event.key === 'return' || event.key === ' ') {
      surface.post({ press: 'play' })
    }
  })

  // An open eye is the color behind its cell; a shut one has nothing behind.
  const isShut = look.isBlinking && !surface.isMotionReduced
  const [left, head, right] = partsOf(isShut ? FROG_BLINKING : FROG)
  const eye = isShut ? {} : { backgroundColor: EYE }

  return (
    <Box>
      <Text dimColor={!look.isUnderPointer}>{OPENING}</Text>
      <Text color={SKIN} {...eye}>
        {left}
      </Text>
      <Text color={SKIN}>{head}</Text>
      <Text color={SKIN} {...eye}>
        {right}
      </Text>
      <Text bold={look.isUnderPointer}>{` ${WORD}`}</Text>
      <Text dimColor={!look.isUnderPointer}>{CLOSING}</Text>
    </Box>
  )
}

export default Play
