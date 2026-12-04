# BRBbit 🐸

Tiny games to play while Claude works.

Claude says "brb" and goes off to work. A small button appears just above the
prompt. Press it and a board opens in its place: you make a move, Claude keeps
working, and when Claude is back the board steps aside, the game keeping its
place for the next turn.

Two games so far. Tic-tac-toe where each player holds at most three marks:
place a fourth and your oldest one leaves the board, so there is never a draw.
And four in a row: drop a disc in one of seven columns, and line up four
before the other side does.

## Install

In Claude Code, type this at the prompt:

```
/plugin install brbbit --marketplace Oomaxime/brbbit
```

## Play

While Claude works, a button sits just above the prompt: `[ play ]`.
Click it and the board opens in its place. It closes when Claude hands the
turn back, and a game you were in the middle of comes back by itself at the
next turn.

- Click a free cell to play. The pointer shows the mark you would place, and
  in four in a row where your disc would land.
- Once you have clicked the board, the arrow keys move over the cells and
  Enter plays; on the tic-tac-toe board `1` to `9` play a cell directly.
- Click `easy`, `medium` or `hard` to change the bot's level.
- Click `tic-tac-toe` or `four in a row` to change game.
- Click `online` to play against someone else: whoever clicked it too, with
  the same game on their board. If nobody is around, you are given back to
  the bot after half a minute.
- `/brb` opens or closes the board by hand, even while Claude is working.
- `/brb off` takes the button away, and `/brb on` brings it back.
- `/brb play` brings the button at once, whatever Claude is doing.

A finished game starts the next one by itself, and the first move changes
hands with every game.

A game against someone is never cut short: when Claude is done, the board
stays until that game is over.

To play against a friend, type `/brb invite` and give them the code it
answers; they type `/brb join` and the code. The room is for the game on your
board. The project's game server keeps the room, and there is nothing to set
up.

## What it can do on your machine

Nothing beyond the game. It keeps the game in progress, your level and your
score in Claude Code's own storage. It reads no file and runs no program. It
is never handed what you ask Claude or what Claude answers: all it hears of
your session is whether Claude is busy.

Against the bot it sends nothing anywhere. To play against someone else it
talks to one game server and sends it a room's code, which game and your
moves, with no name and no account. The server keeps the game in memory while you play, and sees your
IP address, as any server does, without writing it down.

The rules and the bot are in `hooks/engine.wasm`, a WebAssembly module with no
imports, built from the Rust source in the same repository. The project's CI
rebuilds it and refuses a committed file that differs by a single byte, and
fails if the mod asks Claude Code for anything `capabilities.json` does not
list, or hears an event that carries the conversation.

Source, issues and contributions: https://github.com/Oomaxime/brbbit
