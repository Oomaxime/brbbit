//! Tic-tac-toe where nobody holds more than three marks.
//!
//! A player who already has three marks on the board loses the oldest one as
//! the fourth lands. The board never fills, so there is no draw: play goes on
//! until someone lines up their three.

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::game::{Board, Cell, Game, Ghost, Level, Player, Setup, Status, View};
use crate::rng::Rng;
use crate::search::{self, Outcome, Strength};

pub const CELLS: u8 = 9;
pub const MAX_MARKS: usize = 3;

const GLYPHS: [&str; 2] = ["X", "O"];

/// The eight lines, each as a mask of its cells.
const LINES: [u16; 8] = [
    0b000_000_111,
    0b000_111_000,
    0b111_000_000,
    0b001_001_001,
    0b010_010_010,
    0b100_100_100,
    0b100_010_001,
    0b001_010_100,
];

pub struct TicTacToe;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// Each player's marks as cell numbers, oldest first.
    pub marks: [Vec<u8>; 2],
    pub to_move: Player,
    pub winner: Option<Player>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Action {
    /// 0 to 8, row by row from the top left.
    pub cell: u8,
}

fn mask(cells: &[u8]) -> u16 {
    cells.iter().fold(0, |mask, cell| mask | 1 << cell)
}

fn is_line(cells: &[u8]) -> bool {
    cells.len() == MAX_MARKS && LINES.contains(&mask(cells))
}

impl State {
    fn owner(&self, cell: u8) -> Option<Player> {
        (0..2).find(|&player| self.marks[player as usize].contains(&cell))
    }

    /// The mark `player` loses on their next move, if they hold three.
    fn leaving(&self, player: Player) -> Option<u8> {
        let marks = &self.marks[player as usize];
        (marks.len() == MAX_MARKS).then(|| marks[0])
    }
}

impl Game for TicTacToe {
    const ID: &'static str = "tictactoe";
    const TITLE: &'static str = "Tic-Tac-Toe: three marks";
    const WORD: &'static str = "tic-tac-toe";
    const PLAYERS: u8 = 2;
    const HAS_BOT: bool = true;

    type State = State;
    type Action = Action;

    fn new_game(setup: &Setup, _rng: &mut Rng) -> Result<State, String> {
        if setup.first >= Self::PLAYERS {
            return Err("there is no such seat".into());
        }
        Ok(State {
            marks: [Vec::new(), Vec::new()],
            to_move: setup.first,
            winner: None,
        })
    }

    fn check(state: &State) -> Result<(), String> {
        let refuse = || Err("that is no position of this game".into());
        let [x, o] = &state.marks;
        let all: Vec<u8> = x.iter().chain(o).copied().collect();

        // Every mark on a cell of the board, no two on the same one.
        let is_on_the_board = state.to_move < 2
            && state.winner.is_none_or(|winner| winner < 2)
            && x.len() <= MAX_MARKS
            && o.len() <= MAX_MARKS
            && all.iter().all(|&cell| cell < CELLS)
            && mask(&all).count_ones() as usize == all.len();
        if !is_on_the_board {
            return refuse();
        }

        // Players move in turn, so they never differ by more than a mark, and
        // the one who holds fewer is to move. A line is a win and nothing
        // else is; the winner is whoever moved last.
        let mover = state.to_move as usize;
        let lined = [is_line(x), is_line(o)];
        let is_in_turn = x.len().abs_diff(o.len()) <= 1
            && match state.winner {
                Some(winner) => mover == winner as usize && lined[mover] && !lined[1 - mover],
                None => {
                    lined == [false, false]
                        && state.marks[mover].len() <= state.marks[1 - mover].len()
                }
            };

        if is_in_turn {
            Ok(())
        } else {
            refuse()
        }
    }

    fn apply(state: &mut State, action: &Action) -> Result<(), String> {
        if state.winner.is_some() {
            return Err("the game is over".into());
        }
        if action.cell >= CELLS {
            return Err("there is no such cell".into());
        }
        // The mark about to leave still holds its cell while the move is made.
        if state.owner(action.cell).is_some() {
            return Err("that cell is taken".into());
        }

        let player = state.to_move;
        let marks = &mut state.marks[player as usize];
        if marks.len() == MAX_MARKS {
            marks.remove(0);
        }
        marks.push(action.cell);

        if is_line(marks) {
            state.winner = Some(player);
        } else {
            state.to_move = 1 - player;
        }
        Ok(())
    }

    fn view(state: &State) -> View {
        let is_over = state.winner.is_some();
        let cells = (0..CELLS)
            .map(|cell| {
                let owner = state.owner(cell);
                Cell {
                    glyph: owner.map_or("", |player| GLYPHS[player as usize]).into(),
                    tone: owner,
                    dim: !is_over
                        && owner.is_some_and(|player| state.leaving(player) == Some(cell)),
                    highlight: is_over && owner == state.winner,
                    action: (!is_over && owner.is_none()).then(|| json!({ "cell": cell })),
                    ghost: (!is_over && owner.is_none()).then(|| Ghost {
                        glyph: GLYPHS[state.to_move as usize].into(),
                        tone: state.to_move,
                        at: u16::from(cell),
                    }),
                }
            })
            .collect();

        // The board already shows which mark is about to leave: the caption
        // only says whose move it is, or who won.
        let (status, caption) = match state.winner {
            Some(winner) => (
                Status::Won { winner },
                format!("{} wins", GLYPHS[winner as usize]),
            ),
            None => (
                Status::Playing {
                    to_move: state.to_move,
                },
                format!("{} to move", GLYPHS[state.to_move as usize]),
            ),
        };

        View {
            status,
            board: Board {
                rows: 3,
                cols: 3,
                upright: false,
                cells,
            },
            caption,
        }
    }

    fn bot(state: &State, level: Level, rng: &mut Rng) -> Option<Action> {
        if state.winner.is_some() {
            return None;
        }
        search::choose(&Position::of(state), strength_of(level), rng).map(|cell| Action { cell })
    }
}

/// How well the bot plays at each level.
fn strength_of(level: Level) -> Strength {
    match level {
        // Takes a win and blocks a threat it can see, four moves in five:
        // a casual player who moves first wins about two games in three.
        Level::Easy => Strength {
            depth: 2,
            blunders: 20,
        },
        Level::Medium => Strength {
            depth: 3,
            blunders: 0,
        },
        Level::Hard => Strength {
            depth: HARD_DEPTH,
            blunders: 0,
        },
    }
}

/// Far enough to see every forced win a person could set up, and still
/// instant: at most six cells are taken, so a move has three to nine replies.
const HARD_DEPTH: u32 = 10;

/// The state packed for search: copied at every node, so no allocation.
#[derive(Clone, Copy)]
struct Position {
    marks: [[u8; MAX_MARKS]; 2],
    held: [usize; 2],
    to_move: usize,
}

impl Position {
    fn of(state: &State) -> Position {
        let mut position = Position {
            marks: [[0; MAX_MARKS]; 2],
            held: [0; 2],
            to_move: state.to_move as usize,
        };
        for (player, marks) in state.marks.iter().enumerate() {
            position.marks[player][..marks.len()].copy_from_slice(marks);
            position.held[player] = marks.len();
        }
        position
    }

    fn taken(&self) -> u16 {
        (0..2).fold(0, |taken, player| {
            taken | mask(&self.marks[player][..self.held[player]])
        })
    }
}

impl search::Position for Position {
    /// The cell to mark.
    type Move = u8;

    fn moves(&self) -> impl Iterator<Item = u8> {
        let taken = self.taken();
        (0..CELLS).filter(move |cell| taken & (1 << cell) == 0)
    }

    fn play(&self, cell: u8) -> (Position, Outcome) {
        let mut next = *self;
        let player = self.to_move;
        let marks = &mut next.marks[player];
        if next.held[player] == MAX_MARKS {
            marks.rotate_left(1);
            marks[MAX_MARKS - 1] = cell;
        } else {
            marks[next.held[player]] = cell;
            next.held[player] += 1;
        }
        let outcome = if is_line(&marks[..next.held[player]]) {
            Outcome::Wins
        } else {
            Outcome::Continues
        };
        next.to_move = 1 - player;
        (next, outcome)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play(cells: &[u8]) -> State {
        let mut state = TicTacToe::new_game(&Setup::default(), &mut Rng::new(0)).unwrap();
        for &cell in cells {
            TicTacToe::apply(&mut state, &Action { cell }).unwrap();
        }
        state
    }

    fn state(x: &[u8], o: &[u8], to_move: Player) -> State {
        State {
            marks: [x.to_vec(), o.to_vec()],
            to_move,
            winner: None,
        }
    }

    #[test]
    fn a_state_the_rules_could_not_produce_is_refused() {
        let won = |winner| State {
            winner,
            ..state(&[0, 1, 2], &[3, 4], 0)
        };
        // Sound: X has just lined up the top row.
        TicTacToe::check(&won(Some(0))).unwrap();

        for (why, unsound) in [
            ("a line that is not counted as a win", won(None)),
            ("a win for the side without a line", won(Some(1))),
            (
                "a winner on an empty board",
                State {
                    winner: Some(1),
                    ..state(&[], &[], 0)
                },
            ),
            ("three marks to none", state(&[0, 1, 5], &[], 0)),
            ("the side with more marks to move", state(&[0, 1], &[4], 0)),
            ("two marks on one cell", state(&[0], &[0], 1)),
            ("a cell off the board", state(&[9], &[], 1)),
            ("four marks", state(&[0, 1, 5, 6], &[3, 4, 8], 1)),
            ("a seat that does not exist", state(&[], &[], 2)),
        ] {
            assert!(TicTacToe::check(&unsound).is_err(), "{why}");
        }
    }

    #[test]
    fn the_search_plays_by_the_same_rules() {
        // The move rule is written twice: in `apply`, and in the packed form
        // the search reads ahead with. Over random games they must agree on
        // which cells can be played and on which move wins, and every state
        // play reaches must pass `check`.
        for seed in 0..60 {
            let mut rng = Rng::new(seed);
            let setup = Setup {
                first: (seed % 2) as Player,
            };
            let mut state = TicTacToe::new_game(&setup, &mut rng).unwrap();

            for _ in 0..40 {
                TicTacToe::check(&state).unwrap();
                if state.winner.is_some() {
                    break;
                }
                let position = Position::of(&state);
                let after = |cell| {
                    let mut next = state.clone();
                    TicTacToe::apply(&mut next, &Action { cell }).map(|()| next)
                };
                let allowed: Vec<u8> = (0..CELLS).filter(|&cell| after(cell).is_ok()).collect();
                let mut offered: Vec<u8> = search::Position::moves(&position).collect();
                offered.sort_unstable();
                assert_eq!(offered, allowed);

                for &cell in &allowed {
                    let (_, outcome) = search::Position::play(&position, cell);
                    let wins = after(cell).unwrap().winner.is_some();
                    assert_eq!(outcome == Outcome::Wins, wins, "cell {cell}");
                }
                state = after(allowed[rng.below(allowed.len())]).unwrap();
            }
        }
    }

    #[test]
    fn a_fourth_mark_removes_the_oldest() {
        // X: 0, 1, 5 then 6. O: 3, 4, 8.
        let state = play(&[0, 3, 1, 4, 5, 8, 6]);
        assert_eq!(state.marks[0], [1, 5, 6]);
        assert_eq!(state.marks[1], [3, 4, 8]);
        assert_eq!(state.owner(0), None);
    }

    #[test]
    fn the_leaving_mark_still_holds_its_cell() {
        let mut state = play(&[0, 3, 1, 4, 5, 8]);
        // X's oldest mark is on 0 and leaves on this move, but 0 is not free yet.
        assert_eq!(state.leaving(0), Some(0));
        assert!(TicTacToe::apply(&mut state, &Action { cell: 0 }).is_err());
        assert!(TicTacToe::apply(&mut state, &Action { cell: 3 }).is_err());
        assert!(TicTacToe::apply(&mut state, &Action { cell: 9 }).is_err());
    }

    #[test]
    fn three_in_a_row_wins_and_ends_the_game() {
        let mut state = play(&[0, 3, 1, 4, 2]);
        assert_eq!(state.winner, Some(0));
        assert!(TicTacToe::apply(&mut state, &Action { cell: 8 }).is_err());

        let view = TicTacToe::view(&state);
        assert_eq!(view.status, Status::Won { winner: 0 });
        assert!(view.board.cells[..3].iter().all(|cell| cell.highlight));
        assert!(view.board.cells.iter().all(|cell| cell.action.is_none()));
    }

    #[test]
    fn a_line_through_the_mark_that_left_does_not_win() {
        // X holds 0, 1, 5. Marking 2 would line up 0-1-2, but 0 leaves first.
        let mut state = state(&[0, 1, 5], &[3, 7, 8], 0);
        TicTacToe::apply(&mut state, &Action { cell: 2 }).unwrap();
        assert_eq!(state.winner, None);
        assert_eq!(state.marks[0], [1, 5, 2]);
    }

    #[test]
    fn the_view_dims_the_mark_about_to_leave() {
        let view = TicTacToe::view(&play(&[0, 3, 1, 4, 5, 8]));
        let dim: Vec<usize> = (0..9).filter(|&cell| view.board.cells[cell].dim).collect();
        // Both players hold three: each one's oldest is marked.
        assert_eq!(dim, [0, 3]);
        assert!(view.board.cells[0].action.is_none());
        assert!(view.board.cells[2].action.is_some());
    }

    #[test]
    fn a_free_cell_says_which_mark_a_press_would_place() {
        // One move in: O is to play, so every free cell would take an O.
        let view = TicTacToe::view(&play(&[4]));
        let ghost = view.board.cells[0].ghost.as_ref().unwrap();
        assert_eq!((ghost.glyph.as_str(), ghost.tone), ("O", 1));
        // A mark stays on the cell it is put on.
        assert_eq!(ghost.at, 0);
        // A taken cell would take nothing.
        assert!(view.board.cells[4].ghost.is_none());
    }

    #[test]
    fn medium_and_hard_take_a_win_when_it_is_there() {
        // O to move holds 3 and 4: 5 completes the row.
        let state = state(&[0, 8], &[3, 4], 1);
        for level in [Level::Medium, Level::Hard] {
            for seed in 0..20 {
                let action = TicTacToe::bot(&state, level, &mut Rng::new(seed)).unwrap();
                assert_eq!(action.cell, 5, "{level:?}");
            }
        }
    }

    #[test]
    fn medium_and_hard_block_a_threat() {
        // X threatens 2. O has no win of its own and must take it.
        let state = state(&[0, 1], &[4], 1);
        for level in [Level::Medium, Level::Hard] {
            for seed in 0..20 {
                let action = TicTacToe::bot(&state, level, &mut Rng::new(seed)).unwrap();
                assert_eq!(action.cell, 2, "{level:?}");
            }
        }
    }

    #[test]
    fn the_bot_only_plays_open_cells_and_stops_when_the_game_is_over() {
        for seed in 0..50 {
            let mut rng = Rng::new(seed);
            let mut state = TicTacToe::new_game(&Setup::default(), &mut rng).unwrap();
            for _ in 0..40 {
                let level = [Level::Easy, Level::Medium][state.to_move as usize];
                let Some(action) = TicTacToe::bot(&state, level, &mut rng) else {
                    break;
                };
                TicTacToe::apply(&mut state, &action).unwrap();
                TicTacToe::check(&state).unwrap();
            }
            if state.winner.is_some() {
                assert_eq!(TicTacToe::bot(&state, Level::Hard, &mut rng), None);
            }
        }
    }

    /// Games won by `a` and by `b` over `games`, each taking the first move in
    /// turn. A game nobody has won after 80 moves counts for neither.
    fn series(a: Level, b: Level, games: u64) -> (u32, u32) {
        let mut wins = [0, 0];
        for seed in 0..games {
            let mut rng = Rng::new(seed.wrapping_mul(7919) + 1);
            let mut state = TicTacToe::new_game(&Setup::default(), &mut rng).unwrap();
            let a_seat = (seed % 2) as Player;
            for _ in 0..80 {
                let level = if state.to_move == a_seat { a } else { b };
                let Some(action) = TicTacToe::bot(&state, level, &mut rng) else {
                    break;
                };
                TicTacToe::apply(&mut state, &action).unwrap();
            }
            if let Some(winner) = state.winner {
                wins[usize::from(winner != a_seat)] += 1;
            }
        }
        (wins[0], wins[1])
    }

    #[test]
    fn each_level_beats_the_one_below() {
        // Fewer games against hard: its deep search is slow in a debug build.
        for (lower, higher, games) in [
            (Level::Easy, Level::Medium, 200),
            (Level::Medium, Level::Hard, 60),
        ] {
            let (lower_wins, higher_wins) = series(lower, higher, games);
            assert!(
                higher_wins > 2 * lower_wins,
                "{higher:?} won {higher_wins}, {lower:?} won {lower_wins}"
            );
        }
    }

    #[test]
    fn easy_blocks_a_threat_most_of_the_time_but_not_always() {
        // X threatens 2 and O has no win of its own.
        let state = state(&[0, 1], &[4], 1);
        let blocks = (0..200)
            .filter(|&seed| {
                let action = TicTacToe::bot(&state, Level::Easy, &mut Rng::new(seed)).unwrap();
                action.cell == 2
            })
            .count();
        assert!(
            (140..200).contains(&blocks),
            "blocked {blocks} times in 200"
        );
    }
}
