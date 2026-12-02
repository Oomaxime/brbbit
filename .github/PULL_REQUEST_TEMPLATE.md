**What this changes and why**

**How you tested it**

- [ ] `cargo fmt --all` and `cargo clippy --workspace --all-targets -- -D warnings` are clean
- [ ] `cargo test` passes
- [ ] `claude plugin test adapters/claude-code` passes (if the mod changed)
- [ ] `engine.wasm` is rebuilt and committed (if the engine changed)
- [ ] `./scripts/check-mod.sh` passes, and if `capabilities.json` changed, this says why (if the mod changed)
