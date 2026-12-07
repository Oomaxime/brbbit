# Security

## What BRBbit can do on your machine

BRBbit has two parts, and they are held to different rules.

- **The engine** (`engine.wasm`) is WebAssembly with no imports. It cannot read
  a file, open a connection or start a program, whatever its code says. CI
  rebuilds it from the source in a pinned container and refuses a committed
  file that differs by a single byte.
- **The mod** runs inside Claude Code, which would let a mod read files, run
  programs and reach the network. BRBbit reads no file and runs no program.
  Everything it may ask for is listed in
  [`adapters/claude-code/capabilities.json`](adapters/claude-code/capabilities.json):
  the time and a timer, its own command, its own state and storage, drawing,
  loading the engine, and one way out to the network, which the next section
  describes.
  CI asks Claude Code's own validator what the mod uses and fails if anything
  is not on that list.

**The conversation never reaches the mod.** It is not handed what you ask
Claude, what Claude answers or what a tool does. To offer a game while Claude
works, it is told whether Claude is working and nothing else: one signal that
says busy, waiting or idle, and a yes or no with each drawing. The events that
do carry the conversation are named in the same file, under `never`, and CI
fails if the mod hears one of them, even where someone has added it to the
list. Among them is every request Claude Code itself sends: the mod may make
a request of its own, and is never shown anyone else's. The one thing about
your work that the mod is handed is the path of the folder the session started
in, which Claude Code gives every mod at start. BRBbit does not read it.

So a change that made BRBbit read your files or tell a server about your work
could not be merged without the list changing in plain sight, and `main`, the
branch people install from, only moves through a reviewed pull request with
green CI.

These checks narrow what can go wrong; they do not replace reading the code.
If you install BRBbit from a fork or an unmerged branch, none of them has
vouched for what you are running.

## What goes over the network

Against the bot, nothing. BRBbit sends nothing anywhere until you ask to play
against someone else.

When you click `online`, or type `/brb invite` or `/brb join`, the mod talks
to the project's game server and to nothing else. Its address is written in
the mod, where anyone can read it, and is not something to set. One file does it,
[`hooks/room.ts`](adapters/claude-code/hooks/room.ts), and it sends five
things: the room's code, the key of your seat (a random number the server gave
you when you sat down), your moves, and with each request for a seat which
game you want to play and a ticket, which is a random number of the mod's own
making that lets the server give one seat to a request that reaches it twice. No name, no account, nothing about your
machine or your files, and nothing of your session: the mod has no
conversation to send. It goes on asking the server where the room stands, every
second or two, until you go back to the bot or close the board.

What the server answers is never drawn as it came. Your own copy of the engine
reads it, refuses anything the rules of the game could not have produced, and
writes the words on the board itself. A server that has gone wrong, or that
someone has taken over, can show you a position the rules allow. It cannot put
words of its own on your screen, and the mod could do nothing for it on your
machine if it asked.

The key travels over https. The server's address is written in the mod, and
a test fails if it is anything but an https address.

## What the game server keeps

The server is in this repository ([`crates/brbbit-server`](crates/brbbit-server)),
and anyone can run their own. It keeps as little as it can:

- **Rooms, in memory.** For each one: the position of the game, the two keys,
  and when each player was last heard from. A room is dropped a few minutes
  after its last request, and all of them are when the server restarts.
  Nothing is written to a disk and there is no database.
- **No account.** No name, no e-mail address, no password. The server cannot
  tell who you are, only that you hold the key of a seat.
- **Your IP address, for a few seconds.** Every server is told the address a
  request comes from. This one holds it in memory for a few seconds, to keep
  any one address from flooding it, and never writes it down. Whoever hosts a
  server usually keeps request logs of their own, addresses included. The
  project's own server is hosted at [Railway](https://railway.com), whose
  logs and privacy policy are Railway's.
- **The other player never learns your address,** nor anything else about
  you: a stranger met by clicking `online` sees your moves and no more. Each
  of you talks to the server, and not to the other. There is no chat.

Whoever runs a server pays for what it does, so everything in it has a
ceiling: how many rooms it holds, how long a quiet one is kept, how large a
request may be, how long one may take, and how much one address may ask.

## Reporting a vulnerability

Please report a vulnerability privately, not in a public issue.

On GitHub, open the repository's **Security** tab and choose **Report a
vulnerability**. Say what the problem is, how to reproduce it and what it
lets someone do. You will get an answer there.

Worth reporting this way:

- A request that makes the engine panic or loop, or a move it accepts that the
  rules do not allow. The engine takes states and actions from hosts, and one
  day from other players, and checks each state it is handed before using it.
- A way for the mod to do something `capabilities.json` does not list without
  failing the check.
- A way for the mod to be handed a prompt, an answer or a tool call without
  failing the check.
- Anything the mod sends over the network beyond a room's code, a seat's key
  and a move, or any address it reaches other than the game server's.
- A way to make the mod draw something a game server sent without the engine
  having checked it.
- In the game server: a way to play for a seat without its key, to read a
  room without one, to make the server keep more than its limits allow, or to
  get past the limit on requests.
- A way to get a module into the repository that is not what the source
  compiles to.
