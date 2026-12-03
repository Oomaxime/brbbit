// The button that offers a game: one short line in the band above the
// prompt, where the board will open, for as long as Claude works.
//
// It reads `[ play ]`, between the brackets Claude Code puts round its own
// buttons and in the grey of its hints, and nothing on it moves: someone
// glancing at the screen should not notice it. Under the pointer it comes to
// full strength, which is how a terminal says that a click will do something.
// It says nothing of any one game: the same button will offer them all.
//
// It runs on the drawing thread, as `./board.tsx` does. A click anywhere on
// it, or Enter once it has the focus, posts `play`; the hooks module opens the
// board.

import type { ClientModule } from 'claude-code'

import { PLAY } from './offer'

type Look = { isUnderPointer: boolean }

const Play: ClientModule<null, Look> = (_, surface) => {
  const { Box, Text } = surface.elements
  const isUnderPointer = surface.state?.isUnderPointer ?? false

  surface.onPointer(event => {
    if (event.type === 'down' && event.button === 'left') {
      surface.post({ press: 'play' })
    }
    if ((event.type !== 'leave') !== isUnderPointer) {
      surface.setState({ isUnderPointer: event.type !== 'leave' })
    }
  })

  surface.onKey(event => {
    if (event.key === 'return' || event.key === ' ') {
      surface.post({ press: 'play' })
    }
  })

  return (
    <Box>
      <Text dimColor={!isUnderPointer}>{PLAY}</Text>
    </Box>
  )
}

export default Play
