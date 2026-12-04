# 0013. A game against someone is never cut short

- Status: accepted
- Decided: 2026-12-03, in 0.3.2
- Recorded: 2026-12-04, after the fact

## Context

The board steps aside when Claude hands the turn back
([0008](0008-nothing-opens-unasked-a-grey-button.md)). With someone at the
other end, that would leave them in front of a game nobody is playing.

## Decision

- When Claude is done, a game against someone goes on to its end. Its result
  shows for about two seconds, then the seat is given up and the board steps
  aside. If Claude is back at work before that, the room goes on.
- Looking for an opponent stops at once when Claude is done.
- When the other player gives their seat up, the board goes back to the bot
  at once. The server says that a seat was given up on purpose, which is not
  the same as a player who has gone quiet.
- A stranger who has not been heard from for twenty seconds is left.

The same holds in a friend's room and in a stranger's.

## Consequences

- This is the one case where the board stays up after Claude is done.
- A friend's room that outlasts the turn is one game, not an evening of
  them: the seat is given up when that game ends.
