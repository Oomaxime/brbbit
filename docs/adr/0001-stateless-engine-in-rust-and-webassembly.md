# 0001. A stateless rules engine in Rust, compiled to WebAssembly

- Status: accepted
- Decided: 2026-12-01, before the repository was public
- Recorded: 2026-12-04, after the fact

## Context

BRBbit is meant for several coding agents: Claude Code first, Pi and OpenCode
later. Each has its own plugin system, its own language and its own widgets.
Rules written in each adapter would be written once a harness, and would
drift apart.

Playing against someone else was planned from the start. Whatever referees
such a game must apply the rules the two boards apply, and not a copy of
them.

## Decision

The rules are one Rust crate, `brbbit-core`.

- It has one door in, `protocol.rs`: a JSON request, a JSON reply.
- It keeps nothing between calls. A host stores the `match` and the `profile`
  it is handed and passes them back with the next request.
- It has no clock and no source of chance of its own: a host passes a seed.
- It is compiled to a WebAssembly module with three exports and no imports
  (`brbbit-wasm`).

Rust was the maintainer's choice of language.

## Consequences

- Any plugin system that runs JavaScript can load the module, and an adapter
  is a loop: ask, store, draw, wait.
- The module cannot read a file, open a connection or start a program,
  whatever its code says.
- The game server links the same crate and is the referee
  ([0010](0010-online-play-through-a-referee-server.md)).
- States come back from hosts, so every game must check a state it is handed
  and refuse one the rules could not have produced. That is work for each
  game, and it is what lets a board distrust a server.
- The protocol's types are written twice, in Rust and by hand in each
  adapter. The mod's tests run the real engine, which catches a mismatch on
  anything the mod uses.
- The module has to be built and shipped
  ([0007](0007-committed-webassembly-module-rebuilt-by-ci.md)).

## Alternatives considered

- **The rules in each adapter's own language.** One copy a harness, and one
  more for a server.
- **An engine that runs as a program and keeps the game.** A mod would have
  to start a native program, which BRBbit promises not to do, and a reload of
  the mod would lose the game.
