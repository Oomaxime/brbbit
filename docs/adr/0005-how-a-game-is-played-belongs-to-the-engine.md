# 0005. How a game is played belongs to the engine

- Status: accepted
- Decided: 2026-12-02
- Recorded: 2026-12-04, after the fact

## Context

In the first version the mod decided a good deal about the game: when the
bot answers, who opens the next game, when a finished game gives way to a
new one, what the score is. Each new adapter would have written all of that
again, and each would have done it a little differently.

## Decision

`session.rs` in the engine decides how a game is played: against whom, at
which level, who opens (it changes hands with every game), what follows a
move, when the next game starts, the score. It tells the host what to wait
for as `effects`: pauses to wait out and hand back with `wake`.

An adapter draws the view it is given, sends back what was pressed, and
waits when asked. Settings are the engine's too: it lists them in the view,
and a press on one comes back as `choose`.

## Consequences

- The whole loop of the Claude Code mod is about 150 lines
  (`hooks/session.ts`).
- A new game, a new level or a new setting shows in every adapter without a
  change to any of them ([0009](0009-games-chosen-beside-the-board.md)).
- The timers are the host's. After a reload it must arrange again the
  effects that were pending.
- An adapter that grows an `if` about the game is a sign that something
  belongs in the engine.
