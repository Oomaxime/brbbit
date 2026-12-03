//! The referee for games between people far apart.
//!
//! A person opens a room and gives its code to a friend; the server keeps
//! the room, lets each of them play in turn and tells each where it stands.
//! The rules, and what a move does, are the engine's ([`brbbit_core::room`]):
//! the same code that draws the game on each person's machine decides here
//! whether a move is allowed.
//!
//! The server keeps as little as it can. A room lives in memory and is gone a
//! few minutes after its last request, or when the server restarts. There is
//! no account, no name and nothing written to a disk. The address a request
//! comes from is held in memory for a few seconds, to keep any one address
//! from asking too much ([`throttle`]), and is never logged.

pub mod http;
pub mod rooms;
pub mod throttle;
