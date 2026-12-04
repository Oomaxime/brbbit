# 0003. The bot is a game-tree search, not a model call

- Status: accepted
- Decided: 2026-12-01; made common to all games on 2026-12-02
- Recorded: 2026-12-04, after the fact

## Context

The game is played inside an AI coding agent, so asking a model for the
bot's moves was at hand. It would cost the person's tokens, need the
network, answer in seconds and play differently each time it was asked.

## Decision

The bot is a search of the game's tree, negamax with alpha-beta pruning, in
`search.rs`. A game gives it a small copyable form of its state
(`search::Position`): the moves from a position, what each leads to and, for
a game too long to read to its end, how good a position looks. The three
levels are a depth and a share of random moves.

## Consequences

- The bot answers in a few milliseconds, with no request to anyone. Against
  the bot, BRBbit sends nothing anywhere.
- With the same seed it plays the same game, so it can be tested: each level
  must beat the one below.
- A game states its move rule twice, in the rules and in its position. A
  test plays random games and fails the moment the two disagree.
- The search reads a fixed number of moves ahead. A game with many more
  moves a turn will need a limit on time or on positions visited, which is
  not built.
