# 0008. Nothing opens unasked: a grey button offers the game

- Status: accepted
- Decided: 2026-12-02
- Recorded: 2026-12-04, after the fact

## Context

BRBbit is for the time the agent works. The first way to say so was to open
the board by itself a few seconds into a turn. That was dropped for a
button, and the button went through several forms: a small game playing
itself, a bordered button with a light going round it, colored pixel noise,
a frog's eyes that blinked. The last of these shipped in 0.2.0.

Then the principle was stated that settled it: what shows without being
asked for must not draw the eye. Someone has to be able to leave BRBbit on
at work, with a colleague looking at their screen.

## Decision

While Claude works, one short line stands in the band above the prompt:
`[ play ]`.

- It is in the grey of Claude Code's hints, between the brackets Claude Code
  puts round its own buttons. Nothing on it moves. Under the pointer it
  comes to full strength.
- It says nothing of any one game: the same button offers them all.
- It comes with the turn and goes with it. Pressed, it gives its place to
  the board, which steps aside when Claude hands the turn back, the game
  keeping its place.
- `/brb` opens or closes the board by hand. `/brb off` takes the button
  away and `/brb on` brings it back. `/brb play` (0.4.2) brings it at once,
  until it is pressed or the next turn is over.

## Consequences

- No mascot, no color and no animation in anything that shows unasked. The
  frog is in the README and nowhere in the interface.
- A mod cannot change the pointer over what can be clicked: the pointer is
  the terminal's.
- This was narrowed once: a game the person is in the middle of comes back
  without the button ([0017](0017-a-game-underway-comes-back-by-itself.md)).
