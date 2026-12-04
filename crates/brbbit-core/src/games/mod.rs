//! Every game the engine knows. A new game is a module here and one line in
//! [`ALL`].

use crate::game::{DynGame, Erased};

pub mod fourinarow;
pub mod tictactoe;

static TICTACTOE: Erased<tictactoe::TicTacToe> = Erased::new();
static FOURINAROW: Erased<fourinarow::FourInARow> = Erased::new();

/// In the order a host offers them. The first is the one a person who has
/// never chosen is given.
pub static ALL: [&dyn DynGame; 2] = [&TICTACTOE, &FOURINAROW];

pub fn find(id: &str) -> Option<&'static dyn DynGame> {
    ALL.iter().copied().find(|game| game.info().id == id)
}
