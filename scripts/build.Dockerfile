# The one environment the committed WebAssembly module is built in.
#
# The same compiler gives a different file on a Mac and on Linux, so "what the
# source compiles to" only means something for a fixed environment. This is
# it: scripts/build.sh builds here on every machine, and so does CI.
#
# Pinned by digest, so the image cannot change under the tag. To move to a
# newer compiler, change it here and in rust-toolchain.toml together:
# scripts/build.sh refuses to build while the two disagree.
FROM rust:1.91.0-slim@sha256:d9ba8014603166915f7e0fcaa9af09df2a1fc30547e75a72c1d34165139f036a

RUN rustup target add wasm32-unknown-unknown \
 && rustup component add rustfmt clippy
