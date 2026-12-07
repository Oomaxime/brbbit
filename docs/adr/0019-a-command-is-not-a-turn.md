# 0019. A command is not a turn, and the mod is tried in a real session

- Status: accepted
- Decided: 2026-12-04, in 0.5.0

## Context

The mod offers a game while Claude works and takes it away when Claude is
done ([0008](0008-nothing-opens-unasked-a-grey-button.md)). All it hears of
the session is `session.state`: busy, waiting or idle
([0006](0006-the-mod-is-never-handed-the-conversation.md)). It took every
return to idle for the end of a turn.

Claude Code is also busy for as long as a command runs, the mod's own
included, and tells each drawing meanwhile that a turn is running. `/brb`
typed while Claude rests made the session busy some ten milliseconds after
the command started, and idle some forty after it returned. The mod took
that for a turn: its end closed the board the command had just opened, and
took away the button `/brb play` had just brought. A dialog did the same
with `waiting`, then idle.

Every test passed. The test harness does what a test tells it and no more,
and no test said busy around a command. The fault was in 0.4.2 and 0.4.3,
on Claude Code 2.1.333 to 2.1.336, and was found by typing the command.

## Decision

- **A turn is a busy session that no command of the mod's explains.** One
  place says so (`hooks/turn.ts`): a session that turns busy while a command
  of the mod's runs, or within a quarter of a second of its return, is busy
  with that command. `waiting` begins and ends nothing.
- **What a drawing is told is read the same way.** `isWorking` counts as a
  turn only where the session's state does.
- **The mod reads the time** (`clock.now`), which it did not before. A quick
  command can return before Claude Code has said busy, and only the time
  tells that from a turn begun later.
- **A test types a command as Claude Code runs it** (`typed` in the mod's
  tests): busy, then idle, while Claude rests.
- **A change to when the board or the button shows is tried in a real
  session** before it is merged: Claude Code started on the working copy,
  the command typed, the screen read.

## Consequences

- One more thing the mod may ask Claude Code for. The time says nothing of
  the person or their work.
- A turn that begins within a quarter of a second of `/brb` would not be
  seen as one. Nobody types a prompt that fast.
- Only the mod's own commands are known to it. Whether a command of another
  mod makes the session busy in the same way was not tried. If it does, it
  is still taken for a turn, and a board opened to stay closes after it.
- The trial in a real session is done by hand, or by a script that drives a
  terminal. CI does not do it.

## Alternatives

- **A turn is one that lasts.** Anything shorter than a moment would be no
  turn. A command that waits on the network lasts as long as a short turn.
- **Asking Claude Code what the session is on** (`session.info`). It answers
  with the path of the transcript as well, which the mod has no business
  being handed.
