#!/usr/bin/env bash
# Builds the engine as WebAssembly and places it in each harness plugin.
#
#   ./scripts/build.sh           build the module and install it
#   ./scripts/build.sh --check   build it, and fail if the committed one differs
#   ./scripts/build.sh --native  build with this machine's own compiler: quicker
#                                and needs no Docker, but not for committing
#
# Nobody can review a binary by reading it. So the module is always built in
# one fixed environment, the container of scripts/build.Dockerfile, where the
# same source gives the same file byte for byte, and CI runs --check: a
# committed module that is not exactly what the source compiles to fails the
# build. A --native build differs from machine to machine, and CI rejects it.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

committed="adapters/claude-code/hooks/engine.wasm"
target="wasm32-unknown-unknown"

# The compiler version is rust-toolchain.toml's. The container's image names
# it too, with a digest that cannot be worked out from it, so the two are
# checked against each other here instead of being trusted to stay in step.
toolchain="$(sed -n 's/^channel = "\(.*\)"/\1/p' rust-toolchain.toml)"
image="brbbit-build:$toolchain"
if ! grep -q "^FROM rust:$toolchain-" scripts/build.Dockerfile; then
  echo "rust-toolchain.toml pins Rust $toolchain, but scripts/build.Dockerfile builds with another." >&2
  echo "Change both together, then rebuild and commit the module." >&2
  exit 1
fi

mode="install"
where="container"
for argument in "$@"; do
  case "$argument" in
    --check) mode="check" ;;
    --native) where="native" ;;
    # What this script calls itself with, inside the container.
    --inside) where="native"; mode="build" ;;
    *) echo "unknown option: $argument" >&2; exit 2 ;;
  esac
done

if [ "$where" = "container" ]; then
  if ! command -v docker >/dev/null; then
    echo "Docker is needed to build the module the way CI checks it." >&2
    echo "For a build to try on this machine only, run: $0 --native" >&2
    exit 1
  fi

  docker build --quiet --platform linux/amd64 --tag "$image" \
    --file scripts/build.Dockerfile scripts >/dev/null
  mkdir -p target/container
  # The sources are mounted read-only: the container writes its own target
  # folder and nothing else.
  docker run --rm --platform linux/amd64 \
    --volume "$root":/work:ro --volume "$root/target/container":/target \
    --env CARGO_TARGET_DIR=/target --workdir /work \
    "$image" ./scripts/build.sh --inside
  built="target/container/$target/release/brbbit_wasm.wasm"
else
  # The registry folder exists only once the dependencies are downloaded.
  cargo fetch --quiet --locked --target "$target"

  # The compiler writes source paths into the module, in panic messages. They
  # would hold the home directory of whoever built it, so they are rewritten:
  # the standard library's sources back to the name the compiler gives them
  # where they are not installed, the registry and this folder to fixed names.
  sysroot="$(rustc --print sysroot)"
  commit="$(rustc -vV | sed -n 's/^commit-hash: //p')"
  cargo_home="${CARGO_HOME:-$HOME/.cargo}"
  remaps=("$sysroot/lib/rustlib/src/rust=/rustc/$commit" "$root=.")
  for registry in "$cargo_home"/registry/src/*/; do
    if [ -d "$registry" ]; then
      remaps+=("${registry%/}=/cargo/registry")
    fi
  done

  # Cargo reads these flags separated by the unit separator, so a path may
  # hold a space. With --target they reach the module's crates only.
  flags=""
  for remap in "${remaps[@]}"; do
    flags+="${flags:+$'\x1f'}--remap-path-prefix=$remap"
  done

  CARGO_ENCODED_RUSTFLAGS="$flags" \
    cargo build --locked --package brbbit-wasm --target "$target" --release
  built="${CARGO_TARGET_DIR:-target}/$target/release/brbbit_wasm.wasm"
fi

digest() {
  if command -v sha256sum >/dev/null; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

case "$mode" in
  build) ;;
  check)
    if cmp -s "$built" "$committed"; then
      echo "$committed matches the source ($(digest "$built"))"
    else
      echo "$committed is not what the source compiles to." >&2
      echo "  committed: $(digest "$committed")" >&2
      echo "  built:     $(digest "$built")" >&2
      echo "Run ./scripts/build.sh and commit the file it writes." >&2
      exit 1
    fi
    ;;
  install)
    cp "$built" "$committed"
    echo "engine.wasm: $(wc -c < "$built" | tr -d ' ') bytes, $(digest "$built")"
    if [ "$where" = "native" ]; then
      echo "A native build: fine to try here, but CI will reject it if committed."
    fi
    ;;
esac
