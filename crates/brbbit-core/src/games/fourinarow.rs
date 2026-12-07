//! Four in a row: discs dropped into seven columns, six high.
//!
//! A disc falls to the lowest free place of its column. Whoever first lines
//! up four of their own, along a row, a column or a diagonal, wins. A board
//! that fills with no such line is a draw.

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::game::{Board, Cell, Game, Ghost, Level, Player, Setup, Status, View};
use crate::rng::Rng;
use crate::search::{self, Outcome, Strength, WIN};

pub const COLS: usize = 7;
pub const ROWS: usize = 6;
/// How many in a line win.
pub const LINE: usize = 4;

/// Every disc is the same disc: the seat that holds it is told by its tone,
/// the color a host gives each seat.
const DISC: &str = "●";
/// The two seats in words, for where no color can tell them apart.
const NAMES: [&str; 2] = ["Player 1", "Player 2"];

/// The four ways a line runs, as a step along the columns and up the column.
const WAYS: [(isize, isize); 4] = [(1, 0), (0, 1), (1, 1), (1, -1)];

pub struct FourInARow;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// Each column from the left, as the seats of its discs from the bottom
    /// up. A disc rests on the floor or on another: no state says otherwise.
    pub columns: [Vec<Player>; COLS],
    pub to_move: Player,
    pub winner: Option<Player>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Action {
    /// 0 to 6, from the left.
    pub column: u8,
}

impl State {
    /// Whose disc is in `column` at `level`, the floor being level 0.
    fn at(&self, column: isize, level: isize) -> Option<Player> {
        let column = self.columns.get(usize::try_from(column).ok()?)?;
        column.get(usize::try_from(level).ok()?).copied()
    }

    fn discs(&self) -> usize {
        self.columns.iter().map(Vec::len).sum()
    }

    fn is_full(&self) -> bool {
        self.discs() == COLS * ROWS
    }

    /// The places of every line of four or more that `player` holds, as
    /// column and level. Empty where they hold none.
    fn lined(&self, player: Player) -> Vec<(usize, usize)> {
        let mut places = Vec::new();
        for column in 0..COLS as isize {
            for level in 0..ROWS as isize {
                for (across, up) in WAYS {
                    let line = (0..LINE as isize)
                        .map(|step| (column + step * across, level + step * up))
                        .collect::<Vec<_>>();
                    if line
                        .iter()
                        .all(|&(column, level)| self.at(column, level) == Some(player))
                    {
                        places.extend(
                            line.iter()
                                .map(|&(column, level)| (column as usize, level as usize)),
                        );
                    }
                }
            }
        }
        places.sort_unstable();
        places.dedup();
        places
    }

    /// Whether `player` holds a line through the top disc of `column`: the
    /// one that has just landed there.
    fn is_lined_through_top(&self, column: usize, player: Player) -> bool {
        let level = self.columns[column].len() as isize - 1;
        let column = column as isize;
        WAYS.iter().any(|&(across, up)| {
            let run = |sign: isize| {
                (1..LINE as isize)
                    .take_while(|step| {
                        self.at(column + sign * step * across, level + sign * step * up)
                            == Some(player)
                    })
                    .count()
            };
            1 + run(1) + run(-1) >= LINE
        })
    }
}

impl Game for FourInARow {
    const ID: &'static str = "fourinarow";
    const TITLE: &'static str = "Four in a Row";
    const WORD: &'static str = "four in a row";
    const PLAYERS: u8 = 2;
    const HAS_BOT: bool = true;

    type State = State;
    type Action = Action;

    fn new_game(setup: &Setup, _rng: &mut Rng) -> Result<State, String> {
        if setup.first >= Self::PLAYERS {
            return Err("there is no such seat".into());
        }
        Ok(State {
            columns: Default::default(),
            to_move: setup.first,
            winner: None,
        })
    }

    fn check(state: &State) -> Result<(), String> {
        let refuse = || Err("that is no position of this game".into());

        // Every disc a seat's, no column higher than the board.
        let is_on_the_board = state.to_move < 2
            && state.winner.is_none_or(|winner| winner < 2)
            && state
                .columns
                .iter()
                .all(|column| column.len() <= ROWS && column.iter().all(|&disc| disc < 2));
        if !is_on_the_board {
            return refuse();
        }

        // Players drop in turn, so they never differ by more than a disc, and
        // the one who holds fewer is to move.
        let held = |player: Player| {
            state
                .columns
                .iter()
                .flatten()
                .filter(|&&disc| disc == player)
                .count()
        };
        let mover = state.to_move;
        let other = 1 - mover;
        let is_in_turn = match state.winner {
            // The winner moved last, and stays the side to move.
            Some(_) => held(mover) == held(other) || held(mover) == held(other) + 1,
            None => held(mover) == held(other) || held(mover) + 1 == held(other),
        };

        // A line is a win and nothing else is. The game stops at the first
        // one, so the winner's last disc made it: it is the top of a column,
        // and without it they hold no line.
        let is_won_as_said = match state.winner {
            Some(winner) => {
                winner == mover
                    && state.lined(other).is_empty()
                    && (0..COLS).any(|column| {
                        let mut before = state.clone();
                        before.columns[column].pop() == Some(winner)
                            && before.lined(winner).is_empty()
                            && state.is_lined_through_top(column, winner)
                    })
            }
            None => state.lined(0).is_empty() && state.lined(1).is_empty(),
        };

        if is_in_turn && is_won_as_said {
            Ok(())
        } else {
            refuse()
        }
    }

    fn apply(state: &mut State, action: &Action) -> Result<(), String> {
        if state.winner.is_some() || state.is_full() {
            return Err("the game is over".into());
        }
        let column = usize::from(action.column);
        if column >= COLS {
            return Err("there is no such column".into());
        }
        if state.columns[column].len() >= ROWS {
            return Err("that column is full".into());
        }

        let player = state.to_move;
        state.columns[column].push(player);
        if state.is_lined_through_top(column, player) {
            state.winner = Some(player);
        } else {
            state.to_move = 1 - player;
        }
        Ok(())
    }

    fn view(state: &State) -> View {
        let is_over = state.winner.is_some() || state.is_full();
        let lined = state
            .winner
            .map_or_else(Vec::new, |winner| state.lined(winner));
        // The cell a place is drawn on: the board is listed from the top row.
        let cell_of = |column: usize, level: usize| (ROWS - 1 - level) * COLS + column;

        let cells = (0..ROWS * COLS)
            .map(|cell| {
                let column = cell % COLS;
                let level = ROWS - 1 - cell / COLS;
                let owner = state.columns[column].get(level).copied();
                // A press anywhere on a column drops a disc in it, which
                // lands on top of what the column holds.
                let lands = state.columns[column].len();
                let is_open = !is_over && lands < ROWS;

                Cell {
                    glyph: owner.map_or("", |_| DISC).into(),
                    tone: owner,
                    dim: false,
                    highlight: lined.contains(&(column, level)),
                    action: is_open.then(|| json!({ "column": column })),
                    ghost: is_open.then(|| Ghost {
                        glyph: DISC.into(),
                        tone: state.to_move,
                        at: cell_of(column, lands) as u16,
                    }),
                }
            })
            .collect();

        let (status, caption) = match state.winner {
            Some(winner) => (
                Status::Won { winner },
                format!("{} wins", NAMES[winner as usize]),
            ),
            None if is_over => (Status::Draw, "Draw".to_owned()),
            None => (
                Status::Playing {
                    to_move: state.to_move,
                },
                format!("{} to move", NAMES[state.to_move as usize]),
            ),
        };

        View {
            status,
            board: Board {
                rows: ROWS as u8,
                cols: COLS as u8,
                // A rack: where a disc lands is not where it is put.
                upright: true,
                cells,
            },
            caption,
        }
    }

    fn bot(state: &State, level: Level, rng: &mut Rng) -> Option<Action> {
        if state.winner.is_some() {
            return None;
        }
        search::choose(&Position::of(state), strength_of(level), rng)
            .map(|column| Action { column })
    }
}

/// How well the bot plays at each level.
fn strength_of(level: Level) -> Strength {
    match level {
        // Takes a win and blocks a line of three it can see, three moves in
        // four, and never sees a trap being set.
        Level::Easy => Strength {
            depth: 2,
            blunders: 25,
        },
        Level::Medium => Strength {
            depth: 4,
            blunders: 0,
        },
        Level::Hard => Strength {
            depth: HARD_DEPTH,
            blunders: 0,
        },
    }
}

/// As far as the search reads in a blink: with seven columns to choose from
/// at every move, each move further costs several times the one before.
const HARD_DEPTH: u32 = 8;

/// The bits a column takes in a [`Position`]: one a level, and one above the
/// top that is never set, so that no line runs from one column into the next.
const TALL: usize = ROWS + 1;

/// The columns from the middle out: a disc in the middle is part of the most
/// lines, so it is the move most often best.
const MIDDLE_OUT: [u8; COLS] = [3, 2, 4, 1, 5, 0, 6];

/// How far apart two neighbours of a line are, in bits: up a column, along a
/// row, and along each diagonal.
const STRIDES: [usize; 4] = [1, TALL, TALL + 1, TALL - 1];

/// The places of one column, as they stand in the first.
const COLUMN: u64 = (1 << ROWS) - 1;

/// The foot of every column.
const FLOOR: u64 = {
    let mut floor = 0;
    let mut column = 0;
    while column < COLS {
        floor |= 1 << (column * TALL);
        column += 1;
    }
    floor
};

/// Every place on the board.
const BOARD: u64 = FLOOR * COLUMN;

/// Every other level of every column, from the floor: levels 0, 2 and 4.
const FLOOR_AND_EVERY_OTHER: u64 = FLOOR | FLOOR << 2 | FLOOR << 4;

/// Every four places in a line, each as a mask: sixty-nine of them.
const FOURS: [u64; 69] = {
    let mut fours = [0; 69];
    let mut found = 0;
    let mut way = 0;
    while way < STRIDES.len() {
        let stride = STRIDES[way];
        let four = 1 | 1 << stride | 1 << (2 * stride) | 1 << (3 * stride);
        let mut from = 0;
        while from + 3 * stride < COLS * TALL {
            // On the board from end to end: a line that leaves it crosses
            // the bit above a column, or runs past the last one.
            if (four << from) & BOARD == four << from {
                fours[found] = four << from;
                found += 1;
            }
            from += 1;
        }
        way += 1;
    }
    assert!(found == 69);
    fours
};

/// What a four with only one side's discs in it is worth to that side, by
/// how many it holds: a line that can still be made, and how near it is.
///
/// All four is a win, which the search has found by then and does not ask
/// the worth of.
const PROMISE: [i32; LINE + 1] = [0, 1, 4, 12, 0];

/// What an opening is worth: a free place where one more disc makes a four.
/// The other side can never drop a disc right under it.
const OPENING: i32 = 6;

/// What more an opening is worth on a level that falls to its own side.
///
/// When the columns fill up one disc after the other, whoever dropped the
/// first disc of the game drops on the floor and on every other level above
/// it, and the other side on the levels between. An opening on one's own
/// levels is a place the other side ends up having to play under.
const OPENING_IN_STEP: i32 = 14;

/// What a position is worth where the side to move completes a four on this
/// very move: all but a win, and still short of one the search has read.
const ALL_BUT_WON: i32 = 400;

/// The state packed for search: two words, copied at every node.
#[derive(Clone, Copy)]
struct Position {
    /// The discs of the side to move, a bit each: column times [`TALL`],
    /// plus the level.
    mine: u64,
    theirs: u64,
}

impl Position {
    fn of(state: &State) -> Position {
        let mut discs = [0u64; 2];
        for (column, held) in state.columns.iter().enumerate() {
            for (level, &player) in held.iter().enumerate() {
                discs[player as usize] |= 1 << (column * TALL + level);
            }
        }
        let mover = state.to_move as usize;

        Position {
            mine: discs[mover],
            theirs: discs[1 - mover],
        }
    }

    fn taken(&self) -> u64 {
        self.mine | self.theirs
    }
}

/// Whether these discs hold four in a line.
fn has_four(discs: u64) -> bool {
    STRIDES.iter().any(|&stride| {
        let pairs = discs & (discs >> stride);
        pairs & (pairs >> (2 * stride)) != 0
    })
}

/// Where a disc dropped in each column would land, on a board with these
/// places taken. A full column has no such place.
fn landings(taken: u64) -> u64 {
    // Adding one at the foot of a column carries up to its first free bit,
    // which for a full column is the one above the board.
    (taken + FLOOR) & !taken & BOARD
}

/// The free places where one more of `discs` would make a four, whether a
/// disc can land there yet or not.
fn openings(discs: u64, taken: u64) -> u64 {
    // Up a column: on top of three.
    let mut found = (discs << 1) & (discs << 2) & (discs << 3);
    for stride in [TALL, TALL + 1, TALL - 1] {
        // Next to two, with a third beyond them or on the other side.
        let after = (discs << stride) & (discs << (2 * stride));
        found |= after & (discs << (3 * stride));
        found |= after & (discs >> stride);
        let before = (discs >> stride) & (discs >> (2 * stride));
        found |= before & (discs << stride);
        found |= before & (discs >> (3 * stride));
    }

    found & BOARD & !taken
}

fn count(places: u64) -> i32 {
    places.count_ones() as i32
}

impl search::Position for Position {
    /// The column to drop a disc in.
    type Move = u8;

    /// The open columns: first the ones that win, then the ones that stop the
    /// other side from winning, last the ones that hand it a win on top of
    /// the disc dropped, and from the middle out among equals.
    fn moves(&self) -> impl Iterator<Item = u8> {
        let taken = self.taken();
        let landings = landings(taken);
        let wins = openings(self.mine, taken);
        let loses = openings(self.theirs, taken);
        let rank = |column: u8| {
            let landing = landings & (COLUMN << (usize::from(column) * TALL));
            if landing == 0 {
                None
            } else if landing & wins != 0 {
                Some(0)
            } else if landing & loses != 0 {
                Some(1)
            } else if (landing << 1) & loses == 0 {
                Some(2)
            } else {
                Some(3)
            }
        };

        // At most seven moves: they are listed where the search stands, and
        // nothing is allocated for them.
        let mut order = [0; COLS];
        let mut listed = 0;
        for wanted in 0..4 {
            for column in MIDDLE_OUT {
                if rank(column) == Some(wanted) {
                    order[listed] = column;
                    listed += 1;
                }
            }
        }

        order.into_iter().take(listed)
    }

    fn play(&self, column: u8) -> (Position, Outcome) {
        let taken = self.taken();
        let landed = landings(taken) & (COLUMN << (usize::from(column) * TALL));
        let mine = self.mine | landed;

        let outcome = if has_four(mine) {
            Outcome::Wins
        } else if (taken | landed) == BOARD {
            Outcome::Draws
        } else {
            Outcome::Continues
        };
        let next = Position {
            mine: self.theirs,
            theirs: mine,
        };

        (next, outcome)
    }

    fn evaluate(&self) -> i32 {
        let taken = self.taken();
        let landings = landings(taken);
        let mine = openings(self.mine, taken);
        let theirs = openings(self.theirs, taken);

        // A four to complete on this move; or two for the other side to
        // complete on the next, of which one move stops one.
        if mine & landings != 0 {
            return ALL_BUT_WON;
        }
        if count(theirs & landings) >= 2 {
            return -ALL_BUT_WON + 1;
        }

        let promise = |discs: u64, others: u64| -> i32 {
            FOURS
                .iter()
                .filter(|&&four| four & others == 0)
                .map(|&four| PROMISE[(four & discs).count_ones() as usize])
                .sum()
        };
        // Whoever dropped the first disc is to move when the discs are even.
        let (my_levels, their_levels) = if taken.count_ones().is_multiple_of(2) {
            (FLOOR_AND_EVERY_OTHER, FLOOR_AND_EVERY_OTHER << 1)
        } else {
            (FLOOR_AND_EVERY_OTHER << 1, FLOOR_AND_EVERY_OTHER)
        };
        let waiting = !landings;
        let lead = promise(self.mine, self.theirs) - promise(self.theirs, self.mine)
            + OPENING * (count(mine) - count(theirs))
            + OPENING_IN_STEP
                * (count(mine & my_levels & waiting) - count(theirs & their_levels & waiting));

        // Never near what a win it has found is worth.
        lead.clamp(-WIN / 2 + 1, WIN / 2 - 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(first: Player) -> State {
        FourInARow::new_game(&Setup { first }, &mut Rng::new(0)).unwrap()
    }

    /// Drops a disc in each of `columns` in turn, seat 0 first.
    fn play(columns: &[u8]) -> State {
        let mut state = fresh(0);
        for &column in columns {
            FourInARow::apply(&mut state, &Action { column }).unwrap();
        }
        state
    }

    /// The board as text, the top row first: `.` for a free place.
    fn drawn(state: &State) -> Vec<String> {
        FourInARow::view(state)
            .board
            .cells
            .chunks(COLS)
            .map(|row| {
                row.iter()
                    .map(|cell| match cell.tone {
                        Some(0) => 'x',
                        Some(_) => 'o',
                        None => '.',
                    })
                    .collect()
            })
            .collect()
    }

    /// A position written as it is drawn, `x` for seat 0 and `o` for seat 1.
    fn written(rows: [&str; ROWS], to_move: Player) -> State {
        let mut state = fresh(to_move);
        for row in rows.iter().rev() {
            for (column, place) in row.chars().enumerate() {
                match place {
                    'x' => state.columns[column].push(0),
                    'o' => state.columns[column].push(1),
                    _ => {}
                }
            }
        }
        state
    }

    /// A full board with no line of four on it, twenty-one discs each.
    const FULL: [&str; ROWS] = [
        "xxooxxo", "ooxxoox", "xxooxxo", "ooxxoox", "xxooxxo", "ooxxoox",
    ];

    /// A position that is all on the floor.
    fn on_the_floor(floor: &'static str, to_move: Player) -> State {
        let empty = ".......";
        written([empty, empty, empty, empty, empty, floor], to_move)
    }

    #[test]
    fn a_disc_falls_to_the_lowest_free_place() {
        let state = play(&[3, 3, 3, 0]);
        assert_eq!(
            drawn(&state),
            [".......", ".......", ".......", "...x...", "...o...", "o..x..."]
        );
        assert_eq!(state.to_move, 0);
    }

    #[test]
    fn a_full_column_takes_no_more() {
        let mut state = play(&[2, 2, 2, 2, 2, 2]);
        assert!(FourInARow::apply(&mut state, &Action { column: 2 }).is_err());
        assert!(FourInARow::apply(&mut state, &Action { column: 7 }).is_err());
        FourInARow::apply(&mut state, &Action { column: 3 }).unwrap();

        // Nothing on that column answers a press any more.
        let view = FourInARow::view(&state);
        let open: Vec<usize> = (0..COLS)
            .filter(|&column| view.board.cells[column].action.is_some())
            .collect();
        assert_eq!(open, [0, 1, 3, 4, 5, 6]);
        assert!((0..ROWS).all(|row| view.board.cells[row * COLS + 2].action.is_none()));
    }

    #[test]
    fn four_in_a_line_wins_each_way_it_can_run() {
        for (why, columns, cells) in [
            (
                "up a column",
                vec![0, 1, 0, 1, 0, 1, 0],
                vec![14, 21, 28, 35],
            ),
            (
                "along a row",
                vec![0, 0, 1, 1, 2, 2, 3],
                vec![35, 36, 37, 38],
            ),
            (
                "up a diagonal",
                vec![0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3],
                vec![17, 23, 29, 35],
            ),
            (
                "down a diagonal",
                vec![6, 5, 5, 4, 4, 3, 4, 3, 3, 0, 3],
                vec![17, 25, 33, 41],
            ),
        ] {
            let mut state = play(&columns);
            assert_eq!(state.winner, Some(0), "{why}");
            FourInARow::check(&state).unwrap();
            assert!(
                FourInARow::apply(&mut state, &Action { column: 6 }).is_err(),
                "{why}"
            );

            // The line is what the board shows strong, and nothing answers.
            let view = FourInARow::view(&state);
            assert_eq!(view.status, Status::Won { winner: 0 });
            let strong: Vec<usize> = (0..ROWS * COLS)
                .filter(|&cell| view.board.cells[cell].highlight)
                .collect();
            assert_eq!(strong, cells, "{why}");
            assert!(view.board.cells.iter().all(|cell| cell.action.is_none()));
        }
    }

    #[test]
    fn three_in_a_line_is_no_win_and_neither_is_a_line_of_both() {
        assert_eq!(play(&[0, 0, 1, 1, 2, 2]).winner, None);
        // x x o x along the floor.
        assert_eq!(play(&[0, 6, 1, 2, 3]).winner, None);
    }

    #[test]
    fn a_line_does_not_run_from_one_column_into_the_next() {
        // Packed for the search, the top of a column sits next to the foot
        // of the one after: three at the top of one and one at the foot of
        // the next are no line.
        let state = written(
            [
                "x......", "x......", "x......", "o......", "o......", "ox.....",
            ],
            1,
        );
        FourInARow::check(&state).unwrap();
        assert!(!has_four(Position::of(&state).theirs));
        assert!(state.lined(0).is_empty());
    }

    #[test]
    fn a_board_that_fills_with_no_line_is_a_draw() {
        let mut state = written(FULL, 1);
        FourInARow::check(&state).unwrap();
        // The last disc is yet to fall, top right, and seat 1 drops it.
        assert_eq!(state.columns[6].pop(), Some(1));
        FourInARow::check(&state).unwrap();
        assert_eq!(
            FourInARow::bot(&state, Level::Hard, &mut Rng::new(1)),
            Some(Action { column: 6 })
        );

        FourInARow::apply(&mut state, &Action { column: 6 }).unwrap();
        FourInARow::check(&state).unwrap();
        let view = FourInARow::view(&state);
        assert_eq!(view.status, Status::Draw);
        assert_eq!(view.caption, "Draw");
        assert!(view.board.cells.iter().all(|cell| cell.action.is_none()));
        assert!(FourInARow::apply(&mut state, &Action { column: 0 }).is_err());
        assert_eq!(FourInARow::bot(&state, Level::Hard, &mut Rng::new(1)), None);
    }

    #[test]
    fn a_press_anywhere_on_a_column_says_where_the_disc_would_land() {
        // One disc in column 3: the next lands on it, whichever cell of the
        // column is pressed, a taken one included.
        let view = FourInARow::view(&play(&[3]));
        for row in 0..ROWS {
            let cell = &view.board.cells[row * COLS + 3];
            assert_eq!(cell.action, Some(json!({ "column": 3 })));
            let ghost = cell.ghost.as_ref().unwrap();
            assert_eq!((ghost.glyph.as_str(), ghost.tone, ghost.at), ("●", 1, 31));
        }
        // An empty column takes it on the floor.
        assert_eq!(view.board.cells[0].ghost.as_ref().unwrap().at, 35);
    }

    #[test]
    fn a_state_the_rules_could_not_produce_is_refused() {
        // Sound: seat 0 has just lined up the floor.
        let won = play(&[0, 0, 1, 1, 2, 2, 3]);
        FourInARow::check(&won).unwrap();

        let with = |change: &dyn Fn(&mut State)| {
            let mut state = won.clone();
            change(&mut state);
            state
        };
        for (why, unsound) in [
            (
                "a line that is not counted as a win",
                with(&|state| state.winner = None),
            ),
            (
                "a win for the side without a line",
                with(&|state| {
                    state.winner = Some(1);
                    state.to_move = 1;
                }),
            ),
            (
                "a winner who is not the one who moved last",
                with(&|state| state.to_move = 1),
            ),
            (
                "a winner on an empty board",
                State {
                    winner: Some(0),
                    ..fresh(0)
                },
            ),
            (
                // Four on the floor with a disc on each: the game went on
                // after the line was made, whichever disc fell last.
                "a line made before the last disc fell",
                State {
                    columns: [
                        vec![0, 1],
                        vec![0, 1],
                        vec![0, 0],
                        vec![0, 1],
                        vec![],
                        vec![1],
                        vec![1],
                    ],
                    winner: Some(0),
                    ..fresh(0)
                },
            ),
            ("two discs to none", on_the_floor("xx.....", 0)),
            (
                "the side with more discs to move",
                on_the_floor("xxo....", 0),
            ),
            (
                "a column higher than the board",
                State {
                    columns: [
                        vec![0, 1, 0, 1, 0, 1, 0],
                        vec![1],
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                    ],
                    ..fresh(1)
                },
            ),
            (
                "a disc that is nobody's",
                State {
                    columns: [vec![2], vec![], vec![], vec![], vec![], vec![], vec![]],
                    ..fresh(1)
                },
            ),
            (
                "a seat that does not exist",
                State {
                    to_move: 2,
                    ..fresh(0)
                },
            ),
        ] {
            assert!(FourInARow::check(&unsound).is_err(), "{why}");
        }
    }

    #[test]
    fn the_search_plays_by_the_same_rules() {
        // The move rule is written twice: in `apply`, and in the packed form
        // the search reads ahead with. Over random games they must agree on
        // which columns can be played, on which move wins and on which one
        // fills the board, and every state play reaches must pass `check`.
        let mut ends = [0, 0];
        for seed in 0..300 {
            let mut rng = Rng::new(seed);
            let mut state = fresh((seed % 2) as Player);

            loop {
                FourInARow::check(&state).unwrap();
                if state.winner.is_some() || state.is_full() {
                    ends[usize::from(state.winner.is_none())] += 1;
                    break;
                }
                let position = Position::of(&state);
                let after = |column| {
                    let mut next = state.clone();
                    FourInARow::apply(&mut next, &Action { column }).map(|()| next)
                };
                let allowed: Vec<u8> = (0..COLS as u8)
                    .filter(|&column| after(column).is_ok())
                    .collect();
                let mut offered: Vec<u8> = search::Position::moves(&position).collect();
                offered.sort_unstable();
                assert_eq!(offered, allowed);

                for &column in &allowed {
                    let (_, outcome) = search::Position::play(&position, column);
                    let next = after(column).unwrap();
                    let expected = if next.winner.is_some() {
                        Outcome::Wins
                    } else if next.is_full() {
                        Outcome::Draws
                    } else {
                        Outcome::Continues
                    };
                    assert_eq!(outcome, expected, "column {column}");
                }
                state = after(allowed[rng.below(allowed.len())]).unwrap();
            }
        }
        // Random play ends both ways often enough for both to be tried.
        assert!(ends[0] > 200, "{ends:?}");
    }

    #[test]
    fn medium_and_hard_take_a_win_when_it_is_there() {
        // Seat 1 to move holds three on the floor: column 3 completes them.
        let state = written(
            [
                ".......", ".......", ".......", ".......", "xxx....", "ooo...x",
            ],
            1,
        );
        FourInARow::check(&state).unwrap();
        for level in [Level::Medium, Level::Hard] {
            for seed in 0..20 {
                let action = FourInARow::bot(&state, level, &mut Rng::new(seed)).unwrap();
                assert_eq!(action.column, 3, "{level:?}");
            }
        }
    }

    #[test]
    fn medium_and_hard_block_a_line_of_three() {
        // Seat 0 threatens column 3 on the floor. Seat 1 has no win of its
        // own and must take it.
        let state = written(
            [
                ".......", ".......", ".......", ".......", "o......", "xxx.o..",
            ],
            1,
        );
        FourInARow::check(&state).unwrap();
        for level in [Level::Medium, Level::Hard] {
            for seed in 0..20 {
                let action = FourInARow::bot(&state, level, &mut Rng::new(seed)).unwrap();
                assert_eq!(action.column, 3, "{level:?}");
            }
        }
    }

    #[test]
    fn medium_and_hard_see_a_trap_being_set() {
        // Seat 0 holds two in the middle of the floor with both ends free.
        // A third beside them would threaten both ends at once, and only one
        // can be blocked: seat 1 must play next to them now.
        let state = on_the_floor("..xx..o", 1);
        FourInARow::check(&state).unwrap();
        for level in [Level::Medium, Level::Hard] {
            for seed in 0..10 {
                let action = FourInARow::bot(&state, level, &mut Rng::new(seed)).unwrap();
                assert!(
                    [1, 4].contains(&action.column),
                    "{level:?}: {}",
                    action.column
                );
            }
        }
    }

    #[test]
    fn the_bot_only_plays_open_columns_and_stops_when_the_game_is_over() {
        for seed in 0..40 {
            let mut rng = Rng::new(seed);
            let mut state = fresh((seed % 2) as Player);
            loop {
                let level = [Level::Easy, Level::Medium][state.to_move as usize];
                let Some(action) = FourInARow::bot(&state, level, &mut rng) else {
                    break;
                };
                FourInARow::apply(&mut state, &action).unwrap();
                FourInARow::check(&state).unwrap();
            }
            assert!(state.winner.is_some() || state.is_full());
            assert_eq!(FourInARow::bot(&state, Level::Hard, &mut rng), None);
        }
    }

    /// Games won by `a` and by `b` over `games`, each taking the first move
    /// in turn. A draw counts for neither.
    ///
    /// Each game starts from two discs dropped at random, the same two for
    /// the game where `a` opens and the one where `b` does: the levels that
    /// never blunder would otherwise play the same game over and over.
    fn series(a: Level, b: Level, games: u64) -> (u32, u32) {
        let mut wins = [0, 0];
        for game in 0..games {
            let mut rng = Rng::new((game / 2).wrapping_mul(7919) + 1);
            let a_seat = (game % 2) as Player;
            let mut state = fresh(0);
            for _ in 0..2 {
                let column = rng.below(COLS) as u8;
                FourInARow::apply(&mut state, &Action { column }).unwrap();
            }
            loop {
                let level = if state.to_move == a_seat { a } else { b };
                let Some(action) = FourInARow::bot(&state, level, &mut rng) else {
                    break;
                };
                FourInARow::apply(&mut state, &action).unwrap();
            }
            if let Some(winner) = state.winner {
                wins[usize::from(winner != a_seat)] += 1;
            }
        }
        (wins[0], wins[1])
    }

    #[test]
    fn each_level_beats_the_one_below() {
        for (lower, higher, games) in [
            (Level::Easy, Level::Medium, 100),
            (Level::Medium, Level::Hard, 100),
        ] {
            let (lower_wins, higher_wins) = series(lower, higher, games);
            assert!(
                higher_wins > 2 * lower_wins,
                "{higher:?} won {higher_wins}, {lower:?} won {lower_wins}"
            );
        }
    }

    #[test]
    fn the_search_is_offered_the_most_promising_moves_first() {
        let offered = |state: &State| -> Vec<u8> {
            FourInARow::check(state).unwrap();
            search::Position::moves(&Position::of(state)).collect()
        };

        // Nothing to win or to stop: from the middle out.
        assert_eq!(offered(&fresh(0)), MIDDLE_OUT);
        // Seat 1 wins on top of its three in column 6, and stops seat 0 on
        // top of its three in column 0. A disc in column 1 or 5 would let
        // seat 0 complete its row of three on top of it.
        let state = written(
            [
                ".......", ".......", ".......", "x.oo..o", "x.xxx.o", "x.oox.o",
            ],
            1,
        );
        assert_eq!(offered(&state), [6, 0, 3, 2, 4, 1, 5]);
        // A full column is not offered.
        assert_eq!(offered(&play(&[3, 3, 3, 3, 3, 3])), [2, 4, 1, 5, 0, 6]);
    }

    #[test]
    fn an_opening_is_a_free_place_that_completes_a_four() {
        // Over random games, place by place: the masks say what trying each
        // place says, whether a disc can land there yet or not.
        for seed in 0..100 {
            let mut rng = Rng::new(seed);
            let mut state = fresh(0);
            while state.winner.is_none() && !state.is_full() {
                let position = Position::of(&state);
                let taken = position.taken();
                for discs in [position.mine, position.theirs] {
                    let found = openings(discs, taken);
                    for place in (0..COLS * TALL).map(|bit| 1u64 << bit) {
                        let is_opening = place & BOARD & !taken != 0 && has_four(discs | place);
                        assert_eq!(found & place != 0, is_opening, "seed {seed}");
                    }
                }
                // And a disc lands on top of its column.
                for (column, held) in state.columns.iter().enumerate() {
                    let landing = landings(taken) & (COLUMN << (column * TALL));
                    let expected = if held.len() < ROWS {
                        1 << (column * TALL + held.len())
                    } else {
                        0
                    };
                    assert_eq!(landing, expected, "seed {seed}");
                }

                let moves: Vec<u8> = search::Position::moves(&position).collect();
                let column = moves[rng.below(moves.len())];
                FourInARow::apply(&mut state, &Action { column }).unwrap();
            }
        }
    }

    #[test]
    fn what_a_position_looks_worth_stays_far_from_a_win() {
        // Over random games, to their end: however lopsided the board, how
        // it looks is never taken for a win the search has found.
        for seed in 0..50 {
            let mut rng = Rng::new(seed);
            let mut position = Position::of(&fresh(0));
            loop {
                let worth = search::Position::evaluate(&position);
                assert!(worth.abs() < WIN / 2, "{worth}");
                let moves: Vec<u8> = search::Position::moves(&position).collect();
                if moves.is_empty() {
                    break;
                }
                let (next, outcome) =
                    search::Position::play(&position, moves[rng.below(moves.len())]);
                if outcome != Outcome::Continues {
                    break;
                }
                position = next;
            }
        }
        // And an even board looks even to both.
        assert_eq!(search::Position::evaluate(&Position::of(&fresh(0))), 0);
    }
}
