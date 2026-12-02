//! How the built-in opponent picks its move: a game-tree search that any
//! game played in turns by two sides can use.
//!
//! A game describes one thing, its [`Position`]: the moves that can be made
//! from it, what each one leads to and, for a game too long to read to its
//! end, how good a position looks. [`choose`] does the rest. It reads a set
//! number of moves ahead, takes the move that leaves the other side worst
//! off, and plays at random now and then when it is asked to be beatable.
//!
//! The search is negamax with alpha-beta pruning. It fits a game where both
//! sides see everything and what is good for one is as bad for the other.

use crate::rng::Rng;

/// What a win is worth, less one point for each move it takes: the search
/// prefers the quickest win and the slowest loss.
pub const WIN: i32 = 1_000;

/// A position of a game as the search sees it: small enough to copy at every
/// node, so that reading ahead allocates nothing.
pub trait Position: Copy {
    /// What the side to move chooses between: a cell, a column.
    type Move: Copy;

    /// The moves the side to move can make, the most promising first. The
    /// search drops a line as soon as it has found a move good enough, so a
    /// good order makes it much faster; any order finds the same best moves.
    ///
    /// A position with no move counts as lost for the side to move. A game
    /// that ends another way says so from [`Position::play`].
    fn moves(&self) -> impl Iterator<Item = Self::Move>;

    /// The position after the side to move makes `mv`, where it is the other
    /// side's turn, and what the move did.
    fn play(&self, mv: Self::Move) -> (Self, Outcome);

    /// How good the position looks to the side to move, for where the search
    /// stops before the game ends: above zero when it is ahead, below when it
    /// is behind, zero for even.
    ///
    /// Keep it well inside `-WIN / 2..WIN / 2`, so that a position that only
    /// looks good never passes for a win the search has found. A game the
    /// search reads to its end can leave this as it is.
    fn evaluate(&self) -> i32 {
        0
    }
}

/// What a move did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// The side that made it has won.
    Wins,
    /// The game is over with no winner.
    Draws,
    /// It is the other side's turn.
    Continues,
}

/// How well a bot plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Strength {
    /// How many moves ahead it reads, its own included. At 1 it only sees
    /// what its own move does; at 2, the reply to it as well.
    pub depth: u32,
    /// How many moves in a hundred it plays at random instead.
    pub blunders: u64,
}

/// The move a bot of this strength makes from `position`, or `None` where
/// there is no move to make.
///
/// Among moves the search finds equally good it picks at random, so the same
/// position is not always answered the same way.
pub fn choose<P: Position>(position: &P, strength: Strength, rng: &mut Rng) -> Option<P::Move> {
    let moves: Vec<P::Move> = position.moves().collect();
    if moves.is_empty() {
        return None;
    }
    if rng.chance(strength.blunders) {
        return Some(moves[rng.below(moves.len())]);
    }

    let scores: Vec<i32> = moves
        .iter()
        .map(|&mv| score(position, mv, strength.depth))
        .collect();
    let best = scores.iter().copied().max()?;
    let choices: Vec<P::Move> = moves
        .iter()
        .zip(&scores)
        .filter(|&(_, &score)| score == best)
        .map(|(&mv, _)| mv)
        .collect();

    Some(choices[rng.below(choices.len())])
}

/// What `mv` is worth to the side to move, reading `depth` moves ahead in
/// all, this one included.
fn score<P: Position>(position: &P, mv: P::Move, depth: u32) -> i32 {
    let (next, outcome) = position.play(mv);
    match outcome {
        Outcome::Wins => WIN,
        Outcome::Draws => 0,
        Outcome::Continues => -search(&next, depth.saturating_sub(1), 1, -WIN, WIN),
    }
}

/// Negamax with alpha-beta pruning: the best score the side to move can force
/// within `depth` moves, and what the position looks worth where the search
/// stops short of the end. `ply` counts the moves made since the root.
fn search<P: Position>(position: &P, depth: u32, ply: i32, mut alpha: i32, beta: i32) -> i32 {
    if depth == 0 {
        return position.evaluate();
    }
    // With no move to make the side to move has lost, here and now: like any
    // loss, the further off it is, the less bad.
    let mut best = -(WIN - ply);
    for mv in position.moves() {
        let (next, outcome) = position.play(mv);
        let score = match outcome {
            Outcome::Wins => WIN - ply,
            Outcome::Draws => 0,
            Outcome::Continues => -search(&next, depth - 1, ply + 1, -beta, -alpha),
        };
        best = best.max(score);
        alpha = alpha.max(score);
        if alpha >= beta {
            break;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    const SURE: Strength = Strength {
        depth: 12,
        blunders: 0,
    };

    /// Nim: take one to three from the pile, and whoever takes the last one
    /// wins. A pile that is a multiple of four is lost for the side to move;
    /// from any other, the winning move leaves such a pile.
    #[derive(Clone, Copy)]
    struct Nim(u32);

    impl Position for Nim {
        type Move = u32;

        fn moves(&self) -> impl Iterator<Item = u32> {
            let pile = self.0;
            (1..=3).filter(move |&take| take <= pile)
        }

        fn play(&self, take: u32) -> (Nim, Outcome) {
            let left = self.0 - take;
            let outcome = if left == 0 {
                Outcome::Wins
            } else {
                Outcome::Continues
            };
            (Nim(left), outcome)
        }
    }

    /// A game written out by hand: each node lists its moves as what the move
    /// does and the node it leads to, and has a worth for the side to move.
    #[derive(Clone, Copy)]
    struct Tree {
        nodes: &'static [Node],
        at: usize,
    }

    struct Node {
        worth: i32,
        moves: &'static [(Outcome, usize)],
    }

    impl Tree {
        fn root(nodes: &'static [Node]) -> Tree {
            Tree { nodes, at: 0 }
        }
    }

    impl Position for Tree {
        type Move = usize;

        fn moves(&self) -> impl Iterator<Item = usize> {
            0..self.nodes[self.at].moves.len()
        }

        fn play(&self, mv: usize) -> (Tree, Outcome) {
            let (outcome, at) = self.nodes[self.at].moves[mv];
            (Tree { at, ..*self }, outcome)
        }

        fn evaluate(&self) -> i32 {
            self.nodes[self.at].worth
        }
    }

    /// The move chosen from the root of `nodes`, which must be the same
    /// whatever the seed.
    fn choice(nodes: &'static [Node], strength: Strength) -> usize {
        let first = choose(&Tree::root(nodes), strength, &mut Rng::new(0)).unwrap();
        for seed in 1..20 {
            let again = choose(&Tree::root(nodes), strength, &mut Rng::new(seed)).unwrap();
            assert_eq!(again, first, "seed {seed}");
        }
        first
    }

    #[test]
    fn finds_the_winning_move() {
        for pile in [1, 2, 3, 5, 6, 7, 9, 10, 11] {
            for seed in 0..10 {
                let take = choose(&Nim(pile), SURE, &mut Rng::new(seed)).unwrap();
                assert_eq!(take, pile % 4, "pile {pile}");
            }
        }
    }

    #[test]
    fn scores_a_lost_position_as_lost_whatever_the_move() {
        // Every move from a pile of eight leaves the other side a winning one.
        for take in 1..=3 {
            assert!(score(&Nim(8), take, 12) < -WIN / 2, "take {take}");
        }
    }

    #[test]
    fn has_no_move_to_choose_where_there_is_none() {
        assert_eq!(choose(&Nim(0), SURE, &mut Rng::new(0)), None);
    }

    #[test]
    fn prefers_the_quicker_win() {
        // Move 0 wins at once. Move 1 wins too, two moves later.
        static NODES: [Node; 3] = [
            Node {
                worth: 0,
                moves: &[(Outcome::Wins, 0), (Outcome::Continues, 1)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 2)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Wins, 0)],
            },
        ];
        let root = Tree::root(&NODES);
        assert_eq!(score(&root, 0, 12), WIN);
        assert_eq!(score(&root, 1, 12), WIN - 2);
        assert_eq!(choice(&NODES, SURE), 0);
    }

    #[test]
    fn prefers_the_slower_loss() {
        // Move 0 lets the other side win at once. Move 1 loses as well, but
        // only after a move of each side more.
        static NODES: [Node; 4] = [
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 1), (Outcome::Continues, 2)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Wins, 0)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 3)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 1)],
            },
        ];
        assert_eq!(choice(&NODES, SURE), 1);
    }

    #[test]
    fn takes_a_draw_over_a_loss_and_a_win_over_a_draw() {
        // Move 0 draws; move 1 lets the other side win.
        static DRAW_OR_LOSE: [Node; 2] = [
            Node {
                worth: 0,
                moves: &[(Outcome::Draws, 0), (Outcome::Continues, 1)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Wins, 0)],
            },
        ];
        assert_eq!(choice(&DRAW_OR_LOSE, SURE), 0);

        // Move 0 draws; move 1 forces the other side into a lost position.
        static DRAW_OR_WIN: [Node; 3] = [
            Node {
                worth: 0,
                moves: &[(Outcome::Draws, 0), (Outcome::Continues, 1)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 2)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Wins, 0)],
            },
        ];
        assert_eq!(choice(&DRAW_OR_WIN, SURE), 1);

        // The other side does the same: with a draw or a loss to choose from
        // after the root's one move, it draws.
        static THEIR_CHOICE: [Node; 3] = [
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 1)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Draws, 0), (Outcome::Continues, 2)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Wins, 0)],
            },
        ];
        assert_eq!(score(&Tree::root(&THEIR_CHOICE), 0, 12), 0);
    }

    #[test]
    fn goes_by_how_positions_look_where_it_cannot_read_to_the_end() {
        // Neither move ends the game. Move 0 leaves the other side a position
        // it likes, move 1 one it does not.
        static NODES: [Node; 3] = [
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 1), (Outcome::Continues, 2)],
            },
            Node {
                worth: 40,
                moves: &[(Outcome::Continues, 0)],
            },
            Node {
                worth: -40,
                moves: &[(Outcome::Continues, 0)],
            },
        ];
        let one_move_ahead = Strength {
            depth: 1,
            blunders: 0,
        };
        let root = Tree::root(&NODES);
        assert_eq!(score(&root, 0, 1), -40);
        assert_eq!(score(&root, 1, 1), 40);
        assert_eq!(choice(&NODES, one_move_ahead), 1);
    }

    #[test]
    fn a_win_it_has_found_outranks_a_position_that_only_looks_good() {
        // Move 0 leads to positions that keep looking excellent as far as the
        // search reads. Move 1 wins on the third move.
        static NODES: [Node; 6] = [
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 1), (Outcome::Continues, 4)],
            },
            Node {
                worth: -(WIN / 2 - 1),
                moves: &[(Outcome::Continues, 2)],
            },
            Node {
                worth: WIN / 2 - 1,
                moves: &[(Outcome::Continues, 3)],
            },
            Node {
                worth: -(WIN / 2 - 1),
                moves: &[(Outcome::Continues, 2)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 5)],
            },
            Node {
                worth: 0,
                moves: &[(Outcome::Wins, 0)],
            },
        ];
        let three_moves_ahead = Strength {
            depth: 3,
            blunders: 0,
        };
        let root = Tree::root(&NODES);
        assert_eq!(score(&root, 0, 3), WIN / 2 - 1);
        assert_eq!(score(&root, 1, 3), WIN - 2);
        assert_eq!(choice(&NODES, three_moves_ahead), 1);
    }

    #[test]
    fn a_side_with_no_move_has_lost() {
        // Move 0 leaves the other side with nothing to play; move 1 draws.
        static NODES: [Node; 2] = [
            Node {
                worth: 0,
                moves: &[(Outcome::Continues, 1), (Outcome::Draws, 0)],
            },
            Node {
                worth: 0,
                moves: &[],
            },
        ];
        // Like any other win, it is worth a point less for the move it takes
        // the other side to find it has none.
        assert_eq!(score(&Tree::root(&NODES), 0, 12), WIN - 1);
        assert_eq!(choice(&NODES, SURE), 0);
    }

    #[test]
    fn blunders_as_often_as_it_is_told_to() {
        // From a pile of seven the one good move is to take three.
        let count = |blunders| {
            let strength = Strength {
                depth: 12,
                blunders,
            };
            (0..300)
                .filter(|&seed| choose(&Nim(7), strength, &mut Rng::new(seed)) != Some(3))
                .count()
        };
        assert_eq!(count(0), 0);
        // Always at random: one move in three is the good one by chance.
        assert!((150..250).contains(&count(100)), "{}", count(100));
        // Half the time at random, and two of those three times badly.
        assert!((60..140).contains(&count(50)), "{}", count(50));
    }
}
