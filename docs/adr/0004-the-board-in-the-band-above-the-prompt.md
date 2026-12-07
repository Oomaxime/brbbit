# 0004. The board lives in the band above the prompt, and is bare

- Status: accepted; "no frame" is amended by
  [0018](0018-an-upright-board-is-a-rack-and-its-pieces-fall.md) for a board
  that stands upright
- Decided: 2026-12-01 and 2026-12-02
- Recorded: 2026-12-04, after the fact

## Context

The first prototype drew the game in a pane docked beside the conversation.
It was too large and looked foreign. What was wanted instead: something
small, by the prompt, that reads as if it came with Claude Code.

Claude Code gives a mod three places near the prompt. The band above it
takes keys and clicks. The room beside it takes clicks alone. The status
line under it takes nothing.

## Decision

The board is in the band above the prompt.

- It is ruled with thin dim lines. There is no title, no word of
  explanation, no frame and no button to start or hide a game. The score is
  counted and not shown.
- Settings are words to click, the chosen one in bold.
- A cell is played with a click, or with the arrows and Enter once the board
  has been clicked. On a board of nine cells or fewer a digit plays its cell.
- Words on the board are English, as Claude Code's own interface is.
- On a terminal and on the desktop app the mod draws the board itself, in a
  `Client` module: the pointer then shows the mark a press would place.
  Elsewhere, or where there is no room, the same board is drawn with Buttons.

## Consequences

- There are two drawings to keep in step. They share their geometry
  (`hooks/layout.ts`) and one test presses both.
- The band has few lines to give, which shapes how a tall board is drawn
  ([0015](0015-a-view-any-board-game-can-be-drawn-from.md)).
- The board never takes a key the person might be typing into the prompt.

## Alternatives tried and dropped

- A docked pane.
- Cells as numbered buttons between brackets, a gauge or a slider for the
  level, letters as hotkeys: they read as controls, and letters led to
  mistyped actions.
- The board under the prompt, beside the status line. It takes no keys
  there. The drawing made for that try was kept, and moved back to the band.
- A dot-matrix look, shown at three scales next to the ruled board. The
  ruled board was kept.
