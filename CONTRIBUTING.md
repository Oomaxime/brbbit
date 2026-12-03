# Contributing to BRBbit

Thank you for wanting to help. This page says how the project is laid out, how
to run it, and what a change needs before it can be merged.

## Ways to help

- **Report a bug** or **suggest an idea** by opening an issue.
- **Fix something**: issues labelled `good first issue` are a good start.
- **Add a game** to the engine.
- **Add an adapter** for another coding harness.

For anything larger than a small fix, open an issue first so we can agree on
the direction before you spend time on it.

## Your first change, step by step

1. Fork the repository on GitHub and clone your fork.
2. Start a branch from `develop`: `git switch -c my-change origin/develop`.
3. Make the change and run the checks under [Setup](#setup).
4. Push the branch to your fork and open a pull request **into `develop`**.
   GitHub proposes `main` as the base: change it to `develop` before you
   create the pull request, or with **Edit** next to its title afterwards.
5. CI runs on the pull request, and a maintainer reviews it. Push more commits
   to the same branch to answer the review.
6. Once it is approved and CI is green, a maintainer merges it.

## Branches

- **`develop`** is where work lands. Branch from it and open pull requests
  into it.
- **`main`** holds what people install: it is the default branch, the one
  the install command reads. It is protected: nobody pushes to it, and it only
  moves when a maintainer merges `develop` into it through a pull request with
  green CI. A pull request into `main` from anywhere else fails CI.

## Setup

1. Install Rust with [rustup](https://rustup.rs). The `rust-toolchain.toml`
   file installs the right toolchain and the WebAssembly target.
2. Install [Claude Code](https://claude.com/claude-code) to run the mod.
3. Install [Docker](https://docs.docker.com/get-docker/) if you will change
   the engine: the WebAssembly module is built in a container (see below).

```sh
cargo test                                   # the engine's tests
./scripts/build.sh                           # rebuild engine.wasm
./scripts/check-mod.sh                       # the mod: valid, within its capabilities, tests pass
cargo run --package brbbit-server            # the game server, on http://127.0.0.1:8787
claude --plugin-dir adapters/claude-code     # play it: type /brb
```

## How the code is laid out

```
crates/brbbit-core/src
  game.rs        what a game is: the Game trait, and the board a game shows
  games/         one file a game: its rules, its view, its search position
  search.rs      the bot: a game-tree search any two-sided game can use
  session.rs     how a game is played: bot or two players, who opens, what
                 follows a move, the score
  room.rs        a game between people far apart: what the server keeps
                 of it, and the view each player's engine makes of it
  protocol.rs    the one door in: JSON requests, JSON replies
crates/brbbit-wasm     the engine's three WebAssembly exports
crates/brbbit-server   the game server, for two people far apart
  src/http.rs          its five routes, and what a request goes through
  src/rooms.rs         the rooms it holds, and the key to each seat
  src/throttle.rs      how much one address may ask
adapters/claude-code   the Claude Code mod
  hooks/register.tsx   the wiring to Claude Code: when the button and the
                       board show
  hooks/play.tsx       the play button the mod draws itself
  hooks/offer.ts       what that button reads, for its two drawings
  hooks/session.ts     stores what the engine answers, waits when it asks
  hooks/room.ts        the one file that reaches the network: a seat in a
                       room on the game server
  hooks/shown.ts       puts the bot's board up, for the wiring and the room
  hooks/layout.ts      where everything stands in the drawing
  hooks/board.tsx      the board the mod draws itself
  hooks/buttons.tsx    the same board with Buttons, where it cannot
scripts/build.sh       builds engine.wasm and copies it into each adapter
```

Three rules keep the project portable:

- **Rules live in the engine.** An adapter never decides whether a move is
  legal or who won.
- **So does how a game is played.** Whose turn it is, when the bot answers,
  who opens the next game: `session.rs` decides, and tells the adapter what to
  wait for. An adapter that grows an `if` about the game is a sign something
  belongs in the engine.
- **Adapters stay thin.** They draw the view they are given, send back what
  was pressed, and wait when asked. Anything every harness would need is
  written once, in Rust.

### Adding a game

A two-sided board game needs one new file and one line.

1. Add a module under `crates/brbbit-core/src/games/` that implements the
   `Game` trait from `game.rs`: a state, an action, `new_game`, `check`,
   `apply` and `view`. States come back from hosts, so `check` must refuse
   one that breaks what always holds in the game: a piece off the board, a
   win nobody made, the wrong side to move.
2. For its bot, implement `search::Position` for a small copyable form of the
   state: the moves from a position, what each one leads to, and, for a game
   too long to read to its end, how good a position looks. `search::choose`
   does the rest; map the three levels to a depth and a share of random moves,
   as `tictactoe.rs` does, and set `HAS_BOT`. Order the moves best first: the
   search prunes far more.
3. List the game in `ALL` in `games/mod.rs`.
4. Test the rules in the module, as `tictactoe.rs` does. The move rule is now
   written twice, in `apply` and in the search's position: copy
   `the_search_plays_by_the_same_rules`, which plays random games and fails
   the moment the two disagree.

The session, the protocol and the mod need no change for the game to be
played: they deal in boards of cells, not in any one game. What is not there
yet, because one game did not need it:

- **Choosing a game.** The engine opens the first game in `ALL`; the `open`
  request already takes a game's id, but nothing lets a person pick one. The
  form is settled, and waits for a second game: one more line of words beside
  the board, like the level (`tic-tac-toe · connect 4`), with the
  last game played opening first. It belongs in the engine's view, as one
  more setting, so that no adapter has to change. Not a menu to go through
  before each game: that is a click in the way every time.
- **Two people on one keyboard.** The session plays such a game, and does
  not offer it: BRBbit is for one person, while their agent works.
  `Mode::OFFERED` in `session.rs` lists the modes of a match a person may
  choose. Someone else to play against is found online instead: `online`
  stands beside those modes on the board, and a host that reaches a game
  server finds a room when it is pressed (`ONLINE` in `session.rs`, and
  `room.rs`).
- **Boards taller than a few rows.** The mod draws a rule between every two
  rows, which suits three rows and not six.
- **A budget for the search.** It reads a fixed number of moves ahead. A game
  with many moves a turn will need a limit on time or on positions visited.
- **A piece that lands somewhere else.** Under the pointer, a cell shows the
  mark a press would put on that cell. In a game where you press a column and
  the piece drops to the bottom, the hint would show in the wrong place.
- **Draws against the bot.** The session scores them and announces them, but
  no game has had one yet, so that path has only been tried by hand.

If your game needs one of these, open an issue first: it is a design
decision more than a patch.

### Adding an adapter

Create a folder under `adapters/`. Load `engine.wasm` and talk to it through
its three exports (`brbbit_alloc`, `brbbit_dispatch`, `brbbit_free`), which are
documented in `crates/brbbit-wasm/src/lib.rs`. Requests and replies are JSON,
described in `crates/brbbit-core/src/protocol.rs`:

- `open` starts a game; `press` plays the cell a person pressed; `choose`
  sets an option; `wake` hands back an effect once its pause is over.
- Each answers a `match` and a `profile` to store and hand back untouched, a
  `view` to draw, and `effects`: pauses to wait out. An adapter never needs to
  know what an effect is for, only how long to wait.

`adapters/claude-code/hooks/session.ts` is that whole loop in about 150 lines, and
`hooks/protocol.ts` has the types. Those types are written by hand: if you
change one in Rust, change it there too. The mod's tests run the real engine,
so a mismatch on anything the mod uses fails them.

Add your adapter to `scripts/build.sh` so it receives the built module.

### The committed WebAssembly module

`adapters/claude-code/hooks/engine.wasm` is committed so the mod works from a
clone. If your change touches the engine, run `./scripts/build.sh` and commit
the rebuilt file in the same pull request.

A reviewer cannot read a binary, so nobody is asked to trust one. The script
builds the module in a pinned container, where the same source always gives
the same file, and CI rebuilds it and fails unless the committed file is
identical byte for byte. A module that does anything other than what the
source says cannot be merged unnoticed.

`./scripts/build.sh --native` builds with your own compiler, without Docker.
Use it to try a change quickly; its output differs from machine to machine, so
CI rejects it if you commit it.

## What the mod may do on someone's machine

The engine is WebAssembly with no imports: it cannot read a file, open a
connection or start a program, whatever its code says. The mod is different.
It runs inside Claude Code, which would let a mod read files, run programs and
reach the network.

BRBbit reads no file and runs no program, and people install it trusting that.
`adapters/claude-code/capabilities.json` lists every call the mod makes on
Claude Code and every event it hears. `./scripts/check-mod.sh`, which CI runs,
asks Claude Code's own validator what the mod uses and fails if anything is
not on that list.

If your change needs something new, add it to the list in the same pull
request and say why. A new entry is the first thing a reviewer looks at, and
one that reads files, runs programs or reaches the network needs a very good
reason.

One thing is not open to that: the mod is never handed the conversation. The
events that carry what a person types, what Claude answers or what a tool does
are named in the same file, under `never`, and the check fails if the mod
hears one, listed or not. To know that Claude is working, the mod hears
`session.state`, which says busy, waiting or idle and nothing else. The mod
reaches a game server, and a mod that can reach a server must have nothing to
tell it but the game.

The network is one call, `http.fetch`, and one file makes it:
`hooks/room.ts`, to the game server and only once a person has asked to play
against a friend. Keep it there. Two rules hold for anything that crosses it:

- **Out, only the game.** A room's code, a seat's key, a move, and a random
  ticket with each request for a seat. Nothing that says who the person is or
  what they are working on.
- **In, nothing is drawn as it came.** What the server says goes to the
  engine (`watch` in `room.rs`), which refuses what the rules could not have
  produced and writes every word of the view itself. A new field in what the
  server says is a new thing for the engine to check, not for the mod to show.

To try a change to online play, run the server on your machine, set BRBbit's
`Game server` option to `http://127.0.0.1:8787` in `/config`, and open two
sessions with `claude --plugin-dir adapters/claude-code`: `/brb invite` in
one, `/brb join` and the code in the other.

### Trying someone else's change

Running a pull request's mod runs its author's code in your Claude Code.
Before you do:

1. Read what it changes under `adapters/claude-code/hooks/`.
2. Check that CI is green, and look at any change to `capabilities.json`.
3. Run `./scripts/check-mod.sh` on the branch yourself.

## What the interface should feel like

BRBbit should look like a part of the harness it runs in, and stay out of the
way of the work.

- Draw with the harness's own widgets and theme colors.
- Keep it small: the board, the settings, and words only where the board does
  not already say it.
- Never take a key the person might be typing into the prompt.
- Do not suggest a gesture the surface cannot do. A control that looks
  draggable and is not misleads.

## Before you open a pull request

- `cargo fmt --all` and `cargo clippy --workspace --all-targets -- -D warnings`
  are clean.
- `cargo test` passes, and so does `./scripts/check-mod.sh` if you touched
  the mod.
- New behavior has a test.
- The pull request does one thing and says why.

A maintainer reviews every pull request, and `develop` takes none without an
approval. Expect questions and requests for changes; that is the normal course
of a review.

## Licensing of contributions

BRBbit is licensed under the MIT License. By submitting a contribution you
agree that it is licensed under the same terms. You keep the copyright on what
you write. There is no contributor agreement to sign.

Only submit work that is yours to license. If you bring in code from
elsewhere, say where it comes from and under which license.
