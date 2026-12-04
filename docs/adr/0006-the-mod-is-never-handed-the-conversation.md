# 0006. The mod is never handed the conversation

- Status: accepted
- Decided: 2026-12-02
- Recorded: 2026-12-04, after the fact

## Context

Claude Code lets a mod hear what a person types, what Claude answers and
what each tool is asked and returns. An early version of the mod listened to
the events of a turn to know when Claude was working.

Play against someone else was about to give the mod a way out to a server.
A mod that can reach a server must have nothing to tell it but the game.

## Decision

The mod knows one thing about the session: whether Claude is working. It
hears `session.state`, which says busy, waiting or idle and nothing else,
and each drawing is told the same as a yes or no.

`adapters/claude-code/capabilities.json` lists every call the mod makes and
every event it hears. Under `never` it names the events that carry the
conversation. `scripts/check-mod.sh`, which CI runs, asks Claude Code's own
validator what the mod uses, and fails if anything is not on the list, or
if the mod hears a `never` event even where someone has listed it.

## Consequences

- The promise can be checked by a reviewer and is checked by CI. A change
  that broke it could not be merged without the list changing in plain
  sight.
- The mod cannot tell that the person is typing at the prompt: the one
  signal for it carries the prompt's text. Nothing in BRBbit may depend on
  that.
- Every new call or event is a visible change that has to be argued for.
