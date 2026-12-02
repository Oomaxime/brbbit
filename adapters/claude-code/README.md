# BRBbit 🐸

Tiny games to play while Claude works.

Claude says "brb" and goes off to work. A small button appears just above the
prompt. Press it and a board opens in its place: you make a move, Claude keeps
working, and when Claude is back the board steps aside, the game keeping its
place for the next turn.

The first game is tic-tac-toe where each player holds at most three marks:
place a fourth and your oldest one leaves the board, so there is never a draw.

## Install

In Claude Code, type this at the prompt:

```
/plugin install brbbit --marketplace Oomaxime/brbbit
```

## Play

While Claude works, a button sits just above the prompt: `[ ▙▄▄▟ play ]`.
Click it and the board opens in its place.

- Click a free cell to play. The pointer shows the mark you would place.
- Once you have clicked the board, the arrow keys move over the cells, Enter
  plays, and `1` to `9` play a cell directly.
- Click `bot` or `2 players` to change the mode, and `easy`, `medium` or `hard`
  to change the level.
- `/brb` opens or closes the board by hand, even while Claude is working.
- `/brb off` takes the button away, and `/brb on` brings it back.

A finished game starts the next one by itself, and the first move changes
hands with every game.

## What it can do on your machine

Nothing beyond the game. It keeps the game in progress, your level and your
score in Claude Code's own storage, and sends nothing anywhere. It reads no
file, runs no program and never reaches the network. It is never handed what
you ask Claude or what Claude answers: all it hears of your session is whether
Claude is busy.

The rules and the bot are in `hooks/engine.wasm`, a WebAssembly module with no
imports, built from the Rust source in the same repository. The project's CI
rebuilds it and refuses a committed file that differs by a single byte, and
fails if the mod asks Claude Code for anything `capabilities.json` does not
list, or hears an event that carries the conversation.

Source, issues and contributions: https://github.com/Oomaxime/brbbit
