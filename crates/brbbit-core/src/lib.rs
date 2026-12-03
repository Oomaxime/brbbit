//! Headless game engine: rules, bots and view models, with no I/O.
//!
//! The engine keeps nothing between calls. A host (a harness plugin, a game
//! server, a terminal binary) holds each game's state as JSON and hands it
//! back with every request, so the same code runs natively and as
//! WebAssembly, and a server can replay a client's moves to check them.
//!
//! Hosts talk to it through [`handle`], JSON in and JSON out.
//!
//! To add a game, implement [`game::Game`] and list it in [`games`]. Its bot
//! comes from [`search`], given the game's moves; how a game is played in a
//! host (against the bot or between two people, who opens, what follows the
//! end) is [`session`]'s, and how it is played between people far apart is
//! [`room`]'s. None of them needs writing again for a new game.

pub mod game;
pub mod games;
pub mod protocol;
pub mod rng;
pub mod room;
pub mod search;
pub mod session;

pub use protocol::handle;
