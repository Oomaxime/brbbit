# 0007. The WebAssembly module is committed, and CI rebuilds it byte for byte

- Status: accepted
- Decided: 2026-12-02
- Recorded: 2026-12-04, after the fact

## Context

Claude Code installs a plugin by copying its files from the repository.
Nothing is built on the machine of whoever installs, so the engine's module
has to be among those files. A binary cannot be reviewed.

## Decision

`adapters/claude-code/hooks/engine.wasm` is committed. `scripts/build.sh`
builds it in a pinned container, where the same source always gives the same
file. CI rebuilds it and fails unless the committed file is identical byte
for byte.

`./scripts/build.sh --native` builds with the local compiler, to try a
change quickly. Its output differs from machine to machine, and CI rejects
it.

## Consequences

- The mod works from a clone, and nobody is asked to trust a binary: a
  module that does anything other than what the source says cannot be merged
  unnoticed.
- Changing the engine takes Docker, and the rebuilt module goes in the same
  pull request as the change.
- The history carries a binary that changes with every change to the engine.
