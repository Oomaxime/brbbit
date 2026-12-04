# 0017. A game the person is in the middle of comes back by itself

- Status: accepted
- Decided: 2026-12-04, in 0.4.3
- Recorded: 2026-12-04, after the fact

## Context

The board steps aside when Claude hands the turn back, and at the next turn
the button had its place again
([0008](0008-nothing-opens-unasked-a-grey-button.md)). In the middle of a
game that was one click to make at every turn.

## Decision

When Claude is done and the board was up, a game that is underway stays
open for the turn. There is no turn then, so it is off the screen; it is
back with the next one, where it was left.

- A game is underway when it is not over and the person has played in it.
  The view alone says so: two pieces on the board, or one where no cell can
  be pressed, the bot being about to answer.
- A board that was opened and not touched, a game that is over and a board
  closed with `/brb` wait behind the button, as before.

## Consequences

- This narrows "nothing opens unasked": a board can appear at a new turn
  without a press, for someone who was playing and for nobody else.
- It comes back at every turn until the game ends or `/brb` closes it, also
  through a turn during which the person did not play.
