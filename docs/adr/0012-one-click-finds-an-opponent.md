# 0012. One click finds an opponent; a code invites a friend

- Status: accepted
- Decided: 2026-12-03
- Recorded: 2026-12-04, after the fact

## Context

Inviting a friend with a code was built first, as the simpler thing. What
was expected of online play turned out to be something else: open the board,
click a word, be playing against someone.

## Decision

The first line beside the board is `bot · online`.

- `online` asks the server for anyone. Whoever is waiting for the same game
  is seated across; with nobody waiting, the person waits in turn, and after
  half a minute is given back to the bot with a word.
- `/brb invite` opens a room and says its code. `/brb join` and the code
  takes the other seat.
- Both are for the game on the board. Since 0.4.0 the server keeps one
  person waiting a game.
- `bot`, or `/brb`, gives the seat up at any time.

Two people on one keyboard is a mode the engine can play and does not
offer: BRBbit is for one person, while their agent works.

## Consequences

- Finding someone takes two people clicking within the same half minute.
  With few players that will often fail, and the bot is the fallback.
- There is no ranking and no choice of opponent.
