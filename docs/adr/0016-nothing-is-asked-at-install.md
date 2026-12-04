# 0016. Nothing is asked at install: the server's address is in the code

- Status: accepted
- Decided: 2026-12-04, in 0.4.1
- Recorded: 2026-12-04, after the fact

## Context

The game server's address was an option of the mod, with the project's
server as its default. It let someone play on a server of their own, or
empty it to keep the mod off the network.

Claude Code shows a screen of its own right after an install for every
option that is not set, default or not, with an empty field. Its
documentation gives no way to hide an option from that screen. For someone
who has just installed a game, it is a question with no meaning.

## Decision

The mod declares no option. The address is a constant, `SERVER` in
`hooks/room.ts`. A test fails if it is anything but an https address.

The rule behind it: a choice a player does not need is not offered.

## Consequences

- Nothing is asked of whoever installs.
- There is no switch that keeps the mod off the network. It still sends
  nothing until a person clicks `online` or types `/brb invite` or
  `/brb join`, which a test holds it to.
- Playing on a server of one's own means changing the address in a copy of
  the mod.
- Moving the project's server to another address takes a release, and
  copies that are not updated lose online play. That was already true of
  the default.
