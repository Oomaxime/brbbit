# 0002. Each harness draws the engine's view with its own widgets

- Status: accepted
- Decided: 2026-12-01, before the repository was public
- Recorded: 2026-12-04, after the fact

## Context

The engine could draw the board itself, as text, with a terminal library
such as ratatui. Or it could say what is on the board and leave the drawing
to the host. BRBbit should look like a part of the harness it runs in.

## Decision

The engine answers a view, not a picture: a board of cells (what stands on
each, in which tone, whether it is about to leave, what a press on it would
do and show), the settings as lines of options, and a message. Each adapter
draws it with the harness's own widgets and theme colors. No terminal
library is embedded.

## Consequences

- The board takes the harness's theme and looks native to it.
- An adapter writes its own drawing. In the Claude Code mod that is
  `hooks/layout.ts`, and a second drawing with Buttons where the first cannot
  be used.
- The view has to stay general enough for each new game
  ([0015](0015-a-view-any-board-game-can-be-drawn-from.md)).
- ratatui stays an option for a terminal program of BRBbit's own, should one
  be wanted. None is planned.
