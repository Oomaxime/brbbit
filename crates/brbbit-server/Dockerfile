# The game server as a container: one static program, and nothing else.
#
# Built from the repository's root, since the server is compiled with the
# engine beside it:
#
#   docker build --file crates/brbbit-server/Dockerfile --tag brbbit-server .
#   docker run --rm --publish 8787:8787 brbbit-server
#
# The same compiler as the engine's module is built with (scripts/build.Dockerfile),
# pinned by digest so that the image cannot change under the tag.
FROM rust:1.91.0-slim@sha256:d9ba8014603166915f7e0fcaa9af09df2a1fc30547e75a72c1d34165139f036a AS build

WORKDIR /work
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates

# Linked against musl, so that the program carries all it needs and runs with
# no system under it. `--locked`: the dependencies are the ones Cargo.lock
# names, and a build that would need others fails.
RUN target="$(uname -m)-unknown-linux-musl" \
 && rustup target add "$target" \
 && cargo build --locked --profile server --package brbbit-server --target "$target" \
 && cp "target/$target/server/brbbit-server" /brbbit-server

# Nothing but the program: no shell, no package manager, nothing to break into
# and look around from.
FROM scratch
COPY --from=build /brbbit-server /brbbit-server
# Not root. The server opens a port above 1024 and reads no file.
USER 65534:65534
ENV PORT=8787
EXPOSE 8787
ENTRYPOINT ["/brbbit-server"]
