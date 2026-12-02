//! Every game the engine knows. A new game is a module here and one line in
//! [`ALL`].

use crate::game::{DynGame, Erased};

pub mod tictactoe;

static TICTACTOE: Erased<tictactoe::TicTacToe> = Erased::new();

pub static ALL: [&dyn DynGame; 1] = [&TICTACTOE];

pub fn find(id: &str) -> Option<&'static dyn DynGame> {
    ALL.iter().copied().find(|game| game.info().id == id)
}
