# 0009. Games are chosen beside the board, not from a menu

- Status: accepted
- Decided: 2026-12-02; built on 2026-12-04, in 0.4.0
- Recorded: 2026-12-04, after the fact

## Context

With one game there was nothing to choose. Before the second, the question
was where a person would choose: a menu opened by the play button was the
first idea.

## Decision

There is no menu. A menu before each game is a click in the way every time,
for someone who nearly always wants the game they played last.

The games are one more line of words beside the board, like the level:
`tic-tac-toe · four in a row`. The engine adds it to the view as a setting,
`game`. The game last chosen is kept in the profile and is the one that
opens next time.

- The line is the third, under the level, so that the lines that were there
  do not move.
- In a room there is no such line: the game is chosen before the seat is
  taken.
- A game that was just chosen is the person's to open.

## Consequences

- Adding a game to the engine puts its word on every adapter's board, with
  no change to any adapter.
- The line grows with each game. With many games it will need another form,
  which is not designed.
