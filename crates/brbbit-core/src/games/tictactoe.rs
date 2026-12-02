//! Tic-tac-toe where nobody holds more than three marks.
//!
//! A player who already has three marks on the board loses the oldest one as
//! the fourth lands. The board never fills, so there is no draw: play goes on
//! until someone lines up their three.

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::game::{Board, Cell, Game, Ghost, Level, Player, Setup, Status, View};
use crate::rng::Rng;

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
    pub turn: u32,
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
    const PLAYERS: u8 = 2;

    type State = State;
    type Action = Action;

    fn new_game(setup: &Setup, _rng: &mut Rng) -> Result<State, String> {
        if setup.first >= Self::PLAYERS {
            return Err("there is no such seat".into());
        }
        Ok(State {
            marks: [Vec::new(), Vec::new()],
            to_move: setup.first,
            turn: 0,
            winner: None,
        })
    }

    fn check(state: &State) -> Result<(), String> {
        let all: Vec<u8> = state.marks.iter().flatten().copied().collect();
        let is_sound = state.to_move < 2
            && state.winner.is_none_or(|winner| winner < 2)
            && state.marks.iter().all(|marks| marks.len() <= MAX_MARKS)
            && all.iter().all(|&cell| cell < CELLS)
            && mask(&all).count_ones() as usize == all.len();

        if is_sound {
            Ok(())
        } else {
            Err("that is no position of this game".into())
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
        state.turn += 1;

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
            turn: state.turn,
            board: Board {
                rows: 3,
                cols: 3,
                cells,
            },
            caption,
        }
    }

    fn bot(state: &State, level: Level, rng: &mut Rng) -> Option<Action> {
        choose(state, Strength::of(level), rng)
    }
}

/// How well the bot plays: how many moves ahead it reads, its own included,
/// and how many moves in a hundred it plays at random instead.
#[derive(Clone, Copy)]
struct Strength {
    depth: u32,
    blunders: u64,
}

impl Strength {
    fn of(level: Level) -> Strength {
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
}

fn choose(state: &State, strength: Strength, rng: &mut Rng) -> Option<Action> {
    if state.winner.is_some() {
        return None;
    }
    let position = Position::of(state);
    let open: Vec<u8> = position.open().collect();

    if rng.chance(strength.blunders) {
        return Some(Action {
            cell: open[rng.below(open.len())],
        });
    }

    let scored: Vec<(u8, i32)> = open
        .iter()
        .map(|&cell| (cell, position.score_of(cell, strength.depth)))
        .collect();
    let best = scored.iter().map(|&(_, score)| score).max()?;
    let choices: Vec<u8> = scored
        .iter()
        .filter(|&&(_, score)| score == best)
        .map(|&(cell, _)| cell)
        .collect();

    Some(Action {
        cell: choices[rng.below(choices.len())],
    })
}

/// A win is worth this much less one point per move it takes, so the search
/// prefers the quickest win and the slowest loss.
const WIN: i32 = 1_000;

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

    fn open(&self) -> impl Iterator<Item = u8> {
        let taken = self.taken();
        (0..CELLS).filter(move |cell| taken & (1 << cell) == 0)
    }

    /// The position after the side to move marks `cell`, and whether that won.
    fn play(&self, cell: u8) -> (Position, bool) {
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
        let has_won = is_line(&marks[..next.held[player]]);
        next.to_move = 1 - player;
        (next, has_won)
    }

    /// What marking `cell` is worth to the side to move, reading `depth`
    /// moves ahead in all, this one included.
    fn score_of(&self, cell: u8, depth: u32) -> i32 {
        let (next, has_won) = self.play(cell);
        if has_won {
            WIN
        } else {
            -next.search(depth - 1, 1, -WIN, WIN)
        }
    }

    /// Negamax with alpha-beta pruning: the best score the side to move can
    /// force within `depth` moves, 0 where the search sees no end.
    fn search(&self, depth: u32, ply: i32, mut alpha: i32, beta: i32) -> i32 {
        if depth == 0 {
            return 0;
        }
        let mut best = -WIN;
        for cell in self.open() {
            let (next, has_won) = self.play(cell);
            let score = if has_won {
                WIN - ply
            } else {
                -next.search(depth - 1, ply + 1, -beta, -alpha)
            };
            best = best.max(score);
            alpha = alpha.max(score);
            if alpha >= beta {
                break;
            }
        }
        best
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
            turn: (x.len() + o.len()) as u32,
            winner: None,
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
