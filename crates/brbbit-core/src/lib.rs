//! Headless game engine: rules, bots and view models, with no I/O.
//!
//! The engine keeps nothing between calls. A host (a harness plugin, a game
//! server, a terminal binary) holds each game's state as JSON and hands it
//! back with every request, so the same code runs natively and as
//! WebAssembly, and a server can replay a client's moves to check them.
//!
//! Hosts talk to it through [`handle`], JSON in and JSON out. To add a game,
//! implement [`game::Game`] and list it in [`games`].

pub mod game;
pub mod games;
pub mod protocol;
pub mod rng;
pub mod search;

pub use protocol::handle;
