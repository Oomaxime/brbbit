# BRBbit 🐸

Tiny games to play while your coding agent works.

Claude says "brb" and goes off to work. A small button appears just above the
prompt. Press it and a board opens in its place: you make a move, Claude keeps
working, and when Claude is back the board steps aside, the game keeping its
place for the next turn.

```
    ╷   ╷
  X │ · │ O      bot · online
╶───┼───┼───╴    easy · medium · hard
  · │ O │ ·      tic-tac-toe · four in a row
╶───┼───┼───╴
  X │ X │ ·
    ╵   ╵
```

It is drawn to pass for a part of Claude Code: thin dim lines, no title,
nothing to learn first.

## Install

In Claude Code, type this at the prompt:

```
/plugin install brbbit --marketplace Oomaxime/brbbit
```

Answer `y` to add the marketplace, then press Enter to install it for your
user. BRBbit is active at once, and in every session you start after.

- From a shell: `claude plugin install brbbit --marketplace Oomaxime/brbbit`.
- In the desktop app: click **+** next to the prompt box, then **Plugins**,
  **Add marketplace** with `Oomaxime/brbbit`, then **Add plugin**.
- To remove it: `/plugin uninstall brbbit@brbbit`.

You need [Claude Code](https://claude.com/claude-code) 2.1.275 or later, with
mods. The mod API is in early access and may change between releases; BRBbit
was built against Claude Code 2.1.333.

## Play

Give Claude something to do. While it works, a button sits just above the
prompt:

```
[ play ]
```

Click it and the board opens in its place. The board closes when Claude hands
the turn back. If you were in the middle of a game, it comes back by itself at
the next turn, where you left it; otherwise the button does. `/brb` closes the
board for good.

- Click a free cell to play. The pointer shows the mark you would place.
- Once you have clicked the board, the arrow keys move over the cells and
  Enter plays; on the tic-tac-toe board `1` to `9` play a cell directly. Esc
  returns to the prompt.
- Click `easy`, `medium` or `hard` to change the bot's level.
- Click `tic-tac-toe` or `four in a row` to change game. The one you chose
  last is the one that opens next time.
- Click `online` to play against someone else: whoever clicked it too, with
  the same game on their board. If nobody is around, you are given back to
  the bot after half a minute. `bot` brings you back at any time.
- `/brb` opens or closes the board by hand, even while Claude is working.
  `/brbbit` does the same.
- `/brb off` takes the button away, and `/brb on` brings it back.
- `/brb play` brings the button at once, whatever Claude is doing. It stays
  until you click it, or until Claude is next done.

A finished game starts the next one by itself, and the first move changes
hands with every game.

### With a friend

- `/brb invite` opens a room for the game on your board and gives you its
  code, such as `K7QF2M`.
- Your friend types `/brb join K7QF2M` in their own Claude Code.
- You play in turn, and the first move changes hands with every game. `/brb`
  closes the board and leaves the room.

A game against someone is never cut short. When Claude is done the board
stays until the game being played is over, shows who won, and steps aside
then. When the other player leaves, you are given back to the bot at once.

Online or with a friend, the project's game server keeps the room and checks
every move. There is nothing to set up, and BRBbit asks it nothing until you
click `online` or type one of those two commands.

## The games

### Tic-tac-toe with three marks

Each player holds at most three marks. When you place a fourth, your oldest
mark leaves the board. The board never fills, so there is no draw: play goes on
until someone lines up their three.

The mark that will leave on its owner's next move is drawn faint. It still
holds its cell until that move is made.

### Four in a row

```
╭───────────────────────╮
│  ○  ○  ○  ○  ○  ○  ○  │    bot · online
│  ○  ○  ○  ○  ○  ○  ○  │    easy · medium · hard
│  ○  ○  ○  ●  ○  ○  ○  │    tic-tac-toe · four in a row
│  ○  ○  ●  ●  ○  ○  ○  │
│  ○  ●  ●  ●  ●  ○  ○  │
│  ●  ●  ●  ●  ●  ○  ○  │
╰───────────────────────╯
```

A rack of seven columns, six high. Click anywhere on a column and your disc
falls to its lowest free place: the pointer shows where it will land. Your
discs are in one color and the other side's in another. The first to line up
four of their own wins, along a row, up a column or on a diagonal. A board
that fills with no such line is a draw.

## What it can do on your machine

Nothing beyond the game. It keeps the game in progress, your level and your
score in Claude Code's own storage. It reads no file and runs no program. It
is never handed what you ask Claude or what Claude answers: all it hears of
your session is whether Claude is busy.

Against the bot it sends nothing anywhere. To play against someone else it
talks to one game server and sends it a room's code, which game and your
moves, with no name and no account. The server keeps the game in memory while you play, and sees your
IP address, as any server does, without writing it down.

That is checked, not just promised: the project's CI fails if a change makes
BRBbit ask Claude Code for anything more. [SECURITY.md](SECURITY.md) has the
details.

## Where it is going

BRBbit is an early prototype: two games, in Claude Code. Next:

- More games.
- Other coding agents, such as Pi and OpenCode.

---

# For contributors

Ideas, bug reports, new games and adapters for other coding agents are all
welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says how to get a change merged,
step by step. Work lands on the `develop` branch; `main` holds what people
install. Why BRBbit is built the way it is, one decision a page, is in the
[decision records](docs/adr/README.md).

## How it is built

```
crates/brbbit-core     the engine, in Rust: the rules of each game, the bot,
                       and how a game is played
crates/brbbit-wasm     the same engine as a WebAssembly module
crates/brbbit-server   the game server: the referee when two people play
adapters/claude-code   the Claude Code mod: draws the board, sends back
                       what was pressed, waits when asked
```

The engine keeps nothing between calls. A host stores the match it is handed
and passes it back with each request; the engine answers the next match, a
view to draw, and what to wait for before asking again. That gives three
things:

- **One engine for every coding agent.** The WebAssembly module has no imports,
  so any plugin system that runs JavaScript can load it. Whose turn it is,
  when the bot answers and who opens the next game are all decided in the
  engine, so an adapter only draws and waits.
- **A new game is one Rust file.** It states its rules and its moves; the bot's
  search and everything about how a game is played are shared.
- **The referee runs the same code.** The engine checks every state it is
  handed and refuses a move the rules do not allow. The game server is that
  engine behind five routes, so what it allows is exactly what your board
  allows, and each player's own engine checks what the server says before
  drawing it.

The bot is a game-tree search (negamax with alpha-beta pruning). It reads a
few moves ahead, more at each level, and answers in a few milliseconds. No
model is called.

## Build and test

Install Rust with [rustup](https://rustup.rs). The toolchain file adds the
WebAssembly target.

```sh
claude --plugin-dir adapters/claude-code     # run the mod from your clone
cargo test                                   # the engine
./scripts/build.sh                           # rebuild the WebAssembly module
./scripts/check-mod.sh                       # the mod: valid, within its capabilities, tests pass
```

`adapters/claude-code/hooks/engine.wasm` is committed so that the mod works
straight from a clone. Rebuild it whenever the engine changes. The build runs
in a pinned container, so it needs Docker, and it gives the same file on every
machine: CI rebuilds the module and refuses a committed file that differs.

## License

MIT. See [LICENSE](LICENSE).
