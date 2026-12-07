# 0015. A view that any board game can be drawn from

- Status: accepted; its drawing of a tall board is superseded by
  [0018](0018-an-upright-board-is-a-rack-and-its-pieces-fall.md)
- Decided: 2026-12-04, in 0.4.0 and 0.4.1
- Recorded: 2026-12-04, after the fact

## Context

The second game is four in a row: seven columns of six, where a disc lands
at the foot of the column and not where it is pressed. The view and the
drawing had been made for three rows of three and a mark that stays under
the pointer.

## Decision

- **A cell says where its piece would land.** Each cell carries what a press
  on it would place and on which cell (`ghost.at`). Every cell of an open
  column takes the press, and the hint shows at the foot of the column,
  wherever the pointer is on it.
- **A board of any height is drawn.** A board of three rows is ruled both
  ways. A taller one keeps the rules between its columns and has none
  between its rows: six rows take eight lines above the prompt, where a rule
  a row would take thirteen.
- **The keys follow.** The first arrow lands in the middle of the board, and
  digits play only on a board of nine cells or fewer.
- **A draw is a result** the session scores and announces. The first game
  cannot end in one.
- **The game is named for what it is**, `four in a row`, and not after a
  commercial game.

0.4.0 drew the tall board bare, a dot a cell on six lines. 0.4.1 replaced
that with the ruled columns, chosen from pictures of four drawings.

## Consequences

- No adapter has code for any one game.
- The hint can show away from the pointer, which the drawing has to make
  plain: it is the only piece on the board in plain weight.
- The tall board is one line taller than the first game's.
