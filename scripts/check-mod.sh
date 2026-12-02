#!/usr/bin/env bash
# Checks the Claude Code mod: that Claude Code accepts it, that it asks for
# nothing beyond adapters/claude-code/capabilities.json, and that its tests
# pass. Needs the `claude` command; no login is required.
#
# The mod runs inside Claude Code with whatever Claude Code lets a mod do,
# which includes reading files, running programs and reaching the network.
# BRBbit needs none of that. Claude Code's own validator reports every call
# the mod makes and every event it hears, and this script compares that
# report with the list: a change that reaches for something new fails here
# until the list is changed too, in plain sight of the reviewer.
#
# The list also names what the mod must never hear: the events that carry the
# conversation. Those fail here even when someone adds them to the list.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

mod="adapters/claude-code"
report="$(mktemp)"
trap 'rm -f "$report"' EXIT

claude plugin validate "$mod" --json > "$report"

python3 - "$mod/capabilities.json" "$report" <<'PY'
import json
import sys

allowed = json.load(open(sys.argv[1]))
report = json.load(open(sys.argv[2]))

if not report.get("success"):
    sys.exit("Claude Code refuses the mod: run `claude plugin validate adapters/claude-code`.")

calls, events, imports = set(), set(), set()
for content in report.get("contents", []):
    for module in content.get("modules", []):
        uses = module.get("uses", {})
        calls.update(uses.get("calls", []))
        events.update(uses.get("events", []))
    for wasm in content.get("wasm", []):
        for item in wasm.get("file", {}).get("imports", []):
            imports.add(item.get("name", str(item)) if isinstance(item, dict) else str(item))

problems = []
for label, used, key in (
    ("calls", calls, "calls"),
    ("hears", events, "events"),
    ("gives the engine", imports, "wasmImports"),
):
    extra = sorted(used - set(allowed[key]))
    if extra:
        problems.append(f"  the mod {label}: {', '.join(extra)}")

if problems:
    print("The mod reaches for more than adapters/claude-code/capabilities.json allows:")
    print("\n".join(problems))
    print("If the change needs it, add it to that file and say why in the pull request.")
    sys.exit(1)


def is_never(event):
    return any(
        event.startswith(name) if name.endswith(".") else event == name
        for name in allowed["never"]["events"]
    )


private = sorted(event for event in events | set(allowed["events"]) if is_never(event))
if private:
    print("The mod must never be handed the conversation, and these events carry it:")
    print("  " + ", ".join(private))
    print("adapters/claude-code/capabilities.json says why, under \"never\".")
    sys.exit(1)

print("The mod stays within its capabilities.")
print("  calls: " + ", ".join(sorted(calls)))
print("  hears: " + ", ".join(sorted(events)))
print("  gives the engine: " + (", ".join(sorted(imports)) or "nothing"))
print("  and hears nothing of the conversation.")
PY

claude plugin test "$mod"
