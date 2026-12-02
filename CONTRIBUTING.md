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
4. Push the branch to your fork and open a pull request. It targets `develop`
   by default.
5. CI runs on the pull request, and a maintainer reviews it. Push more commits
   to the same branch to answer the review.
6. Once it is approved and CI is green, a maintainer merges it.

## Branches

- **`develop`** is where work lands. Branch from it and open pull requests
  into it.
- **`main`** holds what people install. It is protected: nobody pushes to it,
  and it only moves when a maintainer merges `develop` into it through a pull
  request with green CI.

## Setup

1. Install Rust with [rustup](https://rustup.rs). The `rust-toolchain.toml`
   file installs the right toolchain and the WebAssembly target.
2. Install [Claude Code](https://claude.com/claude-code) to run the mod.
3. Install [Docker](https://docs.docker.com/get-docker/) if you will change
   the engine: the WebAssembly module is built in a container (see below).

```sh
cargo test                                   # the engine's tests
./scripts/build.sh                           # rebuild engine.wasm
claude plugin validate adapters/claude-code  # check the mod
claude plugin test adapters/claude-code      # the mod's tests
claude --plugin-dir adapters/claude-code     # play it: type /brb
```

## How the code is laid out

```
crates/brbbit-core     rules, bots and views; no I/O, no state between calls
crates/brbbit-wasm     the engine's three WebAssembly exports
adapters/claude-code   the Claude Code mod
scripts/build.sh       builds engine.wasm and copies it into each adapter
```

Two rules keep the project portable:

- **Rules live in the engine.** An adapter never decides whether a move is
  legal or who won. It draws the view it is given and sends back the action
  found on the cell that was pressed.
- **Adapters stay thin.** Anything every harness would need belongs in the
  engine, where it is written once.

### Adding a game

1. Add a module under `crates/brbbit-core/src/games/` that implements the
   `Game` trait from `game.rs`: a state, an action, `new_game`, `check`,
   `apply`, `view`, and `bot` if the game has an opponent.
2. List it in `ALL` in `games/mod.rs`.
3. Test the rules in the module, as `tictactoe.rs` does. `check` must refuse
   any state the rules could not produce, because states come back from hosts.

### Adding an adapter

Create a folder under `adapters/`. Load `engine.wasm` and talk to it through
its three exports (`brbbit_alloc`, `brbbit_dispatch`, `brbbit_free`), which are
documented in `crates/brbbit-wasm/src/lib.rs`. Requests and replies are JSON;
the operations are `games`, `new`, `act` and `bot`, described in
`crates/brbbit-core/src/protocol.rs`. Add your adapter to `scripts/build.sh`
so it receives the built module.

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
- `cargo test` passes, and so does `claude plugin test adapters/claude-code`
  if you touched the mod.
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
