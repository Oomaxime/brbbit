# BRBbit's game server

The referee when two people play BRBbit against each other. One of them opens
a room and gives its code to the other; the server keeps the room, lets each
play in turn and tells each where it stands.

It is the game's engine (`crates/brbbit-core`) behind five routes, so what it
allows is exactly what each player's board allows.

## Run it

```sh
cargo run --package brbbit-server        # on http://127.0.0.1:8787
```

Or as a container, from the repository's root:

```sh
docker build --file crates/brbbit-server/Dockerfile --tag brbbit-server .
docker run --rm --publish 8787:8787 brbbit-server
```

The image holds one static program of about a megabyte and nothing else, and
runs in a few megabytes of memory.

| Variable | What it sets |
|---|---|
| `PORT` | The port to listen on. 8787 without it. |
| `BRBBIT_ADDRESS_HEADER` | The header in which the proxy in front of the server names the address a request came from, such as `x-real-ip`. Set it only where every request comes through that proxy: anyone reaching the server directly could write what they like in it. Unset, the address is the connection's. |

The mod plays on the project's server, whose address is written in
`adapters/claude-code/hooks/room.ts` (`SERVER`). To play on your own, change
it there in your copy of the mod. Put the server behind https: a seat's key
is all that keeps the seat.

## The routes

```
POST   /v1/rooms                 open a room            -> 201 { key, snapshot }
POST   /v1/seats                 a seat across from     -> 201 { key, snapshot }
                                 anyone who is waiting
POST   /v1/rooms/{code}/seats    take a seat in it      -> 201 { key, snapshot }
GET    /v1/rooms/{code}          where the room stands  -> 200 { snapshot }
POST   /v1/rooms/{code}/moves    { action }: a move     -> 200 { snapshot }
DELETE /v1/rooms/{code}/seat     give the seat up       -> 204
GET    /health                                          -> 200
```

The last three of the room's routes take the seat's key, as
`Authorization: Bearer <key>`. A refusal answers `{ "error": "..." }`.

A request for a seat (the first three routes) may carry `{ "ticket": "..." }`,
16 to 64 letters, digits, `-` or `_` of the asker's own making. A request can
reach a server more than once, sent again by whatever carries it; with a
ticket it is given the one seat however often it arrives, and without one
each arrival is a seat.

A request for a room or for an opponent (the first two routes) may also carry
`{ "game": "..." }`, the id of the game to play, as the engine names it:
`tictactoe` or `fourinarow`. Without it the room is for the first game the
engine has. A game it does not have is refused with a 409.

`/v1/seats` is how two strangers meet. Whoever asks first is given a room of
their own and waits in it; whoever asks next for the same game is seated
across from them, provided they were heard from in the last few seconds. Neither learns
anything of the other but their moves.

## What it keeps, and its limits

Rooms live in memory: the position of the game, the key to each seat and when
each was last heard from. Nothing is written to a disk. There is no account
and no name. The address a request comes from is held in memory for a few
seconds, to count what that address asks, and is never logged; the server
prints how many rooms are open, and nothing about any of them.

Whoever runs the server pays for what it does, so each of these has a ceiling
(`Limits` in `src/rooms.rs`, `Allowance` in `src/throttle.rs`, and the
constants at the top of `src/http.rs`):

- 5,000 rooms at once.
- A room is dropped 10 minutes after the last request from either seat, and
  after 30 minutes in which nothing was played, however often it is asked
  about.
- A request is at most 2 KB and is given 10 seconds.
- One address may make 40 requests at once and 4 a second after that. Opening
  a room, or asking for an opponent, counts for ten.

The repository's [SECURITY.md](../../SECURITY.md) says what the mod sends
here and how to report a problem.
