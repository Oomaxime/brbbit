// The board drawn with Buttons, for where the mod cannot draw it itself: VS
// Code and the mobile apps have no surface module, and a band too narrow has
// no room for one. A cell and a word are then Buttons, which a click presses
// and which the arrows walk once the band has the focus (ctrl+x tab).
//
// It shows the same view as `board.tsx`, with what a Button allows: under the
// pointer a Button inverts its label, where the mod's own drawing shows the
// mark a press would place.

import type { EngineInterface, RenderInput } from 'claude-code'

import { hasRowRules, middleOf } from './layout'
import type { MatchView } from './protocol'
import { toneOf } from './theme'

// A press on one of these Buttons is heard by the hooks module, as `ui.press`
// (`register.tsx`), which does for it what it does for a press on the mod's
// own drawing: one place decides what a press means, on every surface. So
// the Buttons themselves have nothing to do, and their keys say what they
// are: `cell-4`, `level-hard`, `mode-online`.
const heard = () => undefined

/** Under this many columns the settings go below the board instead of beside it. */
const WIDE = 36

export function drawButtons($: EngineInterface, e: RenderInput<'AbovePrompt'>, view: MatchView) {
  const { Box, Button, Text } = $.ui.resolve(e)
  const { cells, cols, rows } = view.board

  // Where the focus ring starts when the band takes the keys: the center
  // while it is free, else the first free cell.
  const free = cells.flatMap((cell, index) => (cell.action === null ? [] : [index]))
  const center = middleOf(view.board)
  const first = free.includes(center) ? center : free[0]

  // A cell is three columns wide, whatever stands on it.
  const cellOf = (index: number) => {
    const cell = cells[index]

    if (cell === undefined || cell.glyph === '') {
      if (cell !== undefined && cell.action !== null) {
        return (
          <Button
            key={`cell-${index}`}
            label={`Cell ${index + 1}`}
            plain
            dimColor
            autoFocus={index === first ? true : undefined}
            onPress={heard}
          >
            {' · '}
          </Button>
        )
      }

      // Not to press right now: the bot is to move, or the game is over.
      return <Text dimColor>{' · '}</Text>
    }

    return (
      <Text color={toneOf(cell.tone)} dimColor={cell.dim} bold={!cell.dim} inverse={cell.highlight}>
        {` ${cell.glyph} `}
      </Text>
    )
  }

  // A tall board has rules between its columns alone, here as on the mod's
  // own drawing: a line a row.
  const isRuledByRow = hasRowRules(view.board)
  const rule = Array.from({ length: cols }, () => '───').join('┼')
  const columns = Array.from({ length: cols }, (_, column) => column)
  const lines = Array.from({ length: rows }, (_, row) => row).flatMap(row => [
    ...(isRuledByRow && row > 0 ? [<Text dimColor>{rule}</Text>] : []),
    <Box>
      {columns.flatMap(column => [
        ...(column > 0 ? [<Text dimColor>│</Text>] : []),
        cellOf(row * cols + column),
      ])}
    </Box>,
  ])

  return (
    <Box flexDirection={e.props.bodyColumns >= WIDE ? 'row' : 'column'} columnGap={4}>
      <Box flexDirection="column" flexShrink={0}>
        {lines}
      </Box>

      <Box flexDirection="column">
        {/* A setting is its options as words, the chosen one in bold. */}
        {view.settings.map(setting => (
          <Box>
            {setting.options.flatMap((option, index) => [
              ...(index > 0 ? [<Text dimColor>{' · '}</Text>] : []),
              <Button
                key={`${setting.id}-${option.id}`}
                label={option.isChosen ? `${option.word}, selected` : option.word}
                plain
                onPress={heard}
              >
                <Text bold={option.isChosen} dimColor={!option.isChosen}>
                  {option.word}
                </Text>
              </Button>,
            ])}
          </Box>
        ))}
        {view.message !== null && (
          <Box marginTop={1}>
            <Text bold={view.message.isStrong} dimColor={!view.message.isStrong}>
              {view.message.text}
            </Text>
          </Box>
        )}
      </Box>
    </Box>
  )
}
