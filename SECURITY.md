# Security

## What BRBbit can do on your machine

BRBbit has two parts, and they are held to different rules.

- **The engine** (`engine.wasm`) is WebAssembly with no imports. It cannot read
  a file, open a connection or start a program, whatever its code says. CI
  rebuilds it from the source in a pinned container and refuses a committed
  file that differs by a single byte.
- **The mod** runs inside Claude Code, which would let a mod read files, run
  programs and reach the network. BRBbit asks for none of that. Everything it
  may ask for is listed in
  [`adapters/claude-code/capabilities.json`](adapters/claude-code/capabilities.json):
  a timer, its own command, its own state and storage, drawing, and loading
  the engine. CI asks Claude Code's own validator what the mod uses and fails
  if anything is not on that list.

**The conversation never reaches the mod.** It is not handed what you ask
Claude, what Claude answers or what a tool does. To offer a game while Claude
works, it is told whether Claude is working and nothing else: one signal that
says busy, waiting or idle, and a yes or no with each drawing. The events that
do carry the conversation are named in the same file,
under `never`, and CI fails if the mod hears one of them, even where someone
has added it to the list. The one thing about your work that the mod is handed
is the path of the folder the session started in, which Claude Code gives
every mod at start. BRBbit does not read it.

So a change that made BRBbit read your files or call a server could not be
merged without the list changing in plain sight, and `main`, the branch people
install from, only moves through a reviewed pull request with green CI.

These checks narrow what can go wrong; they do not replace reading the code.
If you install BRBbit from a fork or an unmerged branch, none of them has
vouched for what you are running.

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
- A way to get a module into the repository that is not what the source
  compiles to.
