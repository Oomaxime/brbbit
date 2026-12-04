# 0010. Online play goes through a small referee server

- Status: accepted
- Decided: 2026-12-03
- Recorded: 2026-12-04, after the fact

## Context

To play against someone else, the two boards have to reach each other. A
peer-to-peer library was considered. A mod can only make plain web requests;
anything more would mean shipping and starting a native program, which
BRBbit promises not to do.

## Decision

A server keeps the game: `crates/brbbit-server`, the engine behind a handful
of routes.

- A room is a code, a position, a key a seat and when each seat was last
  heard from. Rooms are kept in memory.
- There is no account and no database. A key is all that holds a seat.
- Everything has a ceiling: how many rooms, how long a quiet one is kept,
  how large a request may be, how much one address may ask.
- A board asks where its room stands every second or two.
- The project hosts one server, and the mod knows its address
  ([0016](0016-nothing-is-asked-at-install.md)).

## Consequences

- The server allows exactly what a board allows: it is the same code.
- There is nothing on it worth stealing.
- A restart drops every room, and so every game in progress. The server is
  redeployed by hand, when nobody is playing.
- Asking again and again costs more requests than being told would. A mod
  has no other way.
- The project pays for the server.
- The server and each copy of the mod must both have a game for it to be
  played between them. Since 0.4.0 the mod says which side is behind.

## Alternatives considered

- **Peer to peer.** Needs a native program beside the mod.
