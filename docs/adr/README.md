# Decision records

One page a decision that shapes BRBbit: what was decided, why, and what it
costs. Read the one that covers what you are about to change before you
change it. [CONTRIBUTING.md](../../CONTRIBUTING.md) says how the code is
laid out; these pages say why it is laid out so.

| | Decision | Decided |
|---|---|---|
| [0001](0001-stateless-engine-in-rust-and-webassembly.md) | A stateless rules engine in Rust, compiled to WebAssembly | 2026-12-01 |
| [0002](0002-each-harness-draws-the-view.md) | Each harness draws the engine's view with its own widgets | 2026-12-01 |
| [0003](0003-the-bot-is-a-game-tree-search.md) | The bot is a game-tree search, not a model call | 2026-12-01 |
| [0004](0004-the-board-in-the-band-above-the-prompt.md) | The board lives in the band above the prompt, and is bare | 2026-12-01 and 2026-12-02 |
| [0005](0005-how-a-game-is-played-belongs-to-the-engine.md) | How a game is played belongs to the engine | 2026-12-02 |
| [0006](0006-the-mod-is-never-handed-the-conversation.md) | The mod is never handed the conversation | 2026-12-02 |
| [0007](0007-committed-webassembly-module-rebuilt-by-ci.md) | The WebAssembly module is committed, and CI rebuilds it byte for byte | 2026-12-02 |
| [0008](0008-nothing-opens-unasked-a-grey-button.md) | Nothing opens unasked: a grey button offers the game | 2026-12-02 |
| [0009](0009-games-chosen-beside-the-board.md) | Games are chosen beside the board, not from a menu | 2026-12-02 |
| [0010](0010-online-play-through-a-referee-server.md) | Online play goes through a small referee server | 2026-12-03 |
| [0011](0011-what-crosses-the-network.md) | What crosses the network: out, only the game; in, nothing drawn as it came | 2026-12-03 |
| [0012](0012-one-click-finds-an-opponent.md) | One click finds an opponent; a code invites a friend | 2026-12-03 |
| [0013](0013-a-game-against-someone-is-never-cut-short.md) | A game against someone is never cut short | 2026-12-03 |
| [0014](0014-open-source-under-mit-and-main-is-what-people-install.md) | Open source under MIT, and `main` is what people install | 2026-12-01 and 2026-12-02 |
| [0015](0015-a-view-any-board-game-can-be-drawn-from.md) | A view that any board game can be drawn from | 2026-12-04 |
| [0016](0016-nothing-is-asked-at-install.md) | Nothing is asked at install: the server's address is in the code | 2026-12-04 |
| [0017](0017-a-game-underway-comes-back-by-itself.md) | A game the person is in the middle of comes back by itself | 2026-12-04 |
| [0018](0018-an-upright-board-is-a-rack-and-its-pieces-fall.md) | A board that stands upright is a rack, and its pieces fall | 2026-12-04 |
| [0019](0019-a-command-is-not-a-turn.md) | A command is not a turn, and the mod is tried in a real session | 2026-12-04 |

## Where the first ones come from

Records 0001 to 0017 were written on 2026-12-04, after the fact, from the
project's commits, its documents and the notes kept while it was built. Each
gives the date its decision was taken, and the version it shipped in where
there was one. Where a reason was not written down at the time, the record
says what is known and no more.

## Adding one

A decision is worth a record when someone would otherwise undo it without
knowing what it was for: a rule the code is held to, a thing BRBbit
promises, a form that was chosen over others.

1. Copy [`0000-template.md`](0000-template.md) to the next number, with the
   decision in its name.
2. Write the context, the decision and what it costs. One decision a record.
3. Add its line to the table above, in the same pull request as the change
   it records.

A record that was accepted is not rewritten to say something else. A
decision that changes gets a new record, and the old one's status becomes
`superseded by NNNN`.
