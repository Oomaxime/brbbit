//! What every game implements, and the view model every host draws.

use std::marker::PhantomData;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::rng::Rng;

/// A player's seat, counted from 0.
pub type Player = u8;

/// How strong the built-in opponent plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Easy,
    Medium,
    Hard,
}

impl Level {
    pub const ALL: [Level; 3] = [Level::Easy, Level::Medium, Level::Hard];

    /// The level's name, as a host shows it and sends it back.
    pub fn word(self) -> &'static str {
        match self {
            Level::Easy => "easy",
            Level::Medium => "medium",
            Level::Hard => "hard",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Status {
    Playing { to_move: Player },
    Won { winner: Player },
    Draw,
}

/// How a game is to start.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Setup {
    /// The seat that moves first. [`crate::session`] changes it from one game
    /// to the next, so that nobody always has the first move.
    pub first: Player,
}

/// A position as a game shows it. It says nothing of terminals or pixels:
/// [`crate::session`] turns it into what a host draws, and each host renders
/// that with its own widgets.
#[derive(Debug, Clone)]
pub struct View {
    pub status: Status,
    pub board: Board,
    /// One line about the position, in the game's own terms ("X to move").
    pub caption: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Board {
    pub rows: u8,
    pub cols: u8,
    /// Whether the board stands upright, as a rack does: a piece put in a
    /// column falls to its lowest free cell. A host may draw it so, and show
    /// the fall of a piece that has just arrived.
    pub upright: bool,
    /// Row by row, `rows * cols` of them.
    pub cells: Vec<Cell>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Cell {
    /// What stands on the cell; empty for nothing.
    pub glyph: String,
    /// A color slot the host maps to its palette: a player's seat, a gem's kind.
    pub tone: Option<u8>,
    /// Drawn faint: about to leave the board.
    pub dim: bool,
    /// Drawn strong: part of a winning line, or selected.
    pub highlight: bool,
    /// The action pressing this cell sends back, if pressing it does anything.
    pub action: Option<Value>,
    /// What pressing the cell would put on the board, for a host to hint at
    /// while the cell is aimed at.
    pub ghost: Option<Ghost>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Ghost {
    pub glyph: String,
    pub tone: u8,
    /// The cell it would stand on, by its place in [`Board::cells`]: the
    /// cell pressed, or another where a piece does not stay where it is put,
    /// as a disc dropped in a column falls to the lowest free place.
    pub at: u16,
}

/// A game's rules. States and actions are plain data, so a host can store
/// them, send them over a network and replay them.
pub trait Game {
    const ID: &'static str;
    const TITLE: &'static str;
    /// The game's name among the others, as a host shows it for a person to
    /// choose: short, and written as a setting is.
    const WORD: &'static str;
    const PLAYERS: u8;
    /// Whether [`Game::bot`] plays this game. A game without a bot is played
    /// between people only, and is offered no mode and no level.
    const HAS_BOT: bool = false;

    type State: Serialize + DeserializeOwned;
    type Action: Serialize + DeserializeOwned;

    /// A fresh game. Refuses a setup the game cannot start from, such as a
    /// first seat it does not have.
    fn new_game(setup: &Setup, rng: &mut Rng) -> Result<Self::State, String>;

    /// Refuses a state that the rules could not have produced. States come
    /// back from hosts, so nothing else may assume one is sound.
    fn check(state: &Self::State) -> Result<(), String>;

    fn apply(state: &mut Self::State, action: &Self::Action) -> Result<(), String>;

    fn view(state: &Self::State) -> View;

    /// The built-in opponent's move, or `None` for a position with no move
    /// to make. A game that implements it sets [`Game::HAS_BOT`].
    fn bot(state: &Self::State, level: Level, rng: &mut Rng) -> Option<Self::Action> {
        let _ = (state, level, rng);
        None
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInfo {
    pub id: &'static str,
    pub title: &'static str,
    pub word: &'static str,
    pub players: u8,
    pub has_bot: bool,
}

/// A [`Game`] with its types erased to JSON, so the protocol can hold every
/// game in one list.
pub trait DynGame: Sync {
    fn info(&self) -> GameInfo;
    fn new_game(&self, setup: Setup, seed: u64) -> Result<(Value, View), String>;
    fn view(&self, state: &Value) -> Result<View, String>;
    fn act(&self, state: Value, action: Value) -> Result<(Value, View), String>;
    fn bot(&self, state: Value, level: Level, seed: u64) -> Result<Option<Value>, String>;
}

pub struct Erased<G>(PhantomData<fn() -> G>);

impl<G> Erased<G> {
    pub const fn new() -> Self {
        Erased(PhantomData)
    }
}

impl<G> Default for Erased<G> {
    fn default() -> Self {
        Self::new()
    }
}

fn load<G: Game>(state: Value) -> Result<G::State, String> {
    let state: G::State =
        serde_json::from_value(state).map_err(|error| format!("unreadable state: {error}"))?;
    G::check(&state)?;
    Ok(state)
}

fn save<T: Serialize>(value: &T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

impl<G: Game> DynGame for Erased<G> {
    fn info(&self) -> GameInfo {
        GameInfo {
            id: G::ID,
            title: G::TITLE,
            word: G::WORD,
            players: G::PLAYERS,
            has_bot: G::HAS_BOT,
        }
    }

    fn new_game(&self, setup: Setup, seed: u64) -> Result<(Value, View), String> {
        let state = G::new_game(&setup, &mut Rng::new(seed))?;
        Ok((save(&state)?, G::view(&state)))
    }

    fn view(&self, state: &Value) -> Result<View, String> {
        Ok(G::view(&load::<G>(state.clone())?))
    }

    fn act(&self, state: Value, action: Value) -> Result<(Value, View), String> {
        let mut state = load::<G>(state)?;
        let action: G::Action = serde_json::from_value(action)
            .map_err(|error| format!("unreadable action: {error}"))?;
        G::apply(&mut state, &action)?;
        Ok((save(&state)?, G::view(&state)))
    }

    fn bot(&self, state: Value, level: Level, seed: u64) -> Result<Option<Value>, String> {
        let state = load::<G>(state)?;
        G::bot(&state, level, &mut Rng::new(seed))
            .map(|action| save(&action))
            .transpose()
    }
}
