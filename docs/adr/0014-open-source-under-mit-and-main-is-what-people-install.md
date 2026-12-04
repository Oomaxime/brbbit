# 0014. Open source under MIT, and `main` is what people install

- Status: accepted
- Decided: 2026-12-01 and 2026-12-02
- Recorded: 2026-12-04, after the fact

## Context

The project is meant to be improved by anyone who wants to help. It needed a
license, a way to be installed and a way to take changes without breaking
what people have installed.

## Decision

- **License.** MIT. Apache-2.0 was chosen first and replaced on 2026-12-02.
  The copyright holder is "The BRBbit contributors". Contributors keep the
  copyright on what they write, and there is no agreement to sign.
- **Install.** From the repository, which holds a marketplace file of its
  own: `/plugin install brbbit --marketplace Oomaxime/brbbit`. That reads
  `main`.
- **Branches.** Work lands on `develop`. `main` moves only when `develop` is
  merged into it through a pull request with green CI: `Engine`, `Mod` and
  `Base branch`, the last of which refuses a pull request into `main` from
  anywhere else.
- **Versions.** The plugin's `version` changes with every release. Claude
  Code decides from it whether an installed copy is out of date: commits
  pushed without changing it reach nobody.
- **The server** is deployed from `main`, by hand.

## Consequences

- A release is a merge into `main`, and nothing reaches the people who have
  installed BRBbit before it.
- Claude Code does not update a plugin from a marketplace like this one
  unless its user has turned that on, and has no notice to tell them a new
  version exists. People update by hand.
- Anthropic's plugin directory was tried on 2026-12-02, and its validation
  refused the mod: a plugin with a hooks module is taken from verified
  organizations only. BRBbit is distributed from its repository for now.
