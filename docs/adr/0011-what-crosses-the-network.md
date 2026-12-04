# 0011. What crosses the network: out, only the game; in, nothing drawn as it came

- Status: accepted
- Decided: 2026-12-03
- Recorded: 2026-12-04, after the fact

## Context

With a server, the mod reaches the network for the first time
([0010](0010-online-play-through-a-referee-server.md)). People install
BRBbit trusting what it does on their machine, and the server is one more
thing that could be wrong or be taken over.

## Decision

One file reaches the network, `hooks/room.ts`, with one call, `http.fetch`,
and only once a person has asked to play against someone else.

- **Out, only the game.** A room's code, a seat's key, a move, and with each
  request for a seat which game it is for and a random ticket. Nothing that
  says who the person is or what they are working on: the mod has none of it
  to send ([0006](0006-the-mod-is-never-handed-the-conversation.md)).
- **In, nothing is drawn as it came.** What the server answers goes to the
  engine (`watch` in `room.rs`), which refuses what the rules could not have
  produced and writes every word of the view itself.

The ticket came with 0.3.1. In a real game one click had reached the server
as three requests for a seat, and seated one person in two rooms. The mod
now asks for one seat at a time, and a ticket makes a request that arrives
twice one seat.

## Consequences

- A server that has gone wrong can show a position the rules allow. It
  cannot put words of its own on a screen.
- There is no chat, and neither player learns anything of the other but
  their moves.
- A new field in what the server says is a new thing for the engine to
  check, not for the mod to show.
- The mod's tests cannot reach the network. They run against a stand-in
  server, and say nothing about real timing: a change to online play is not
  known to work until a real game has been played.
