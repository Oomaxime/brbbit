//! A game between people far apart.
//!
//! One person opens a room and gives its code to a friend, who joins it; or
//! opens one for anyone, and the server seats the next person who asks for an
//! opponent in it. A server keeps the room and is the referee: it holds the game's state, plays
//! a move only for the seat whose turn it is, and opens the next game when one
//! ends. That is [`Room`], and it is all a server knows of a game.
//!
//! Each person's own engine draws what they see. The server tells a seat
//! where its room stands with a [`Snapshot`], and [`watch`] turns one into the
//! view a host draws, after checking it as the engine checks anything a host
//! hands back. So nothing a server says is drawn as it came: a server that
//! has gone wrong can show a person a position the rules allow, and no more.
//!
//! Like the rest of the engine, this keeps no clock and draws no numbers of
//! its own: the server says what time it is, and supplies the seeds.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::game::{DynGame, Player, Setup, Status};
use crate::games;
use crate::session::{modes, MatchView, Message, NEXT_PAUSE_MS};

/// What a room's code is written with: no letter or digit that reads as
/// another when the code is said aloud or copied by hand.
pub const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/// How long a room's code is: short enough to say, and with thirty-one
/// characters to draw from, some nine hundred million codes.
pub const CODE_LENGTH: usize = 6;

/// The code that `number` spells. A server draws the number at random, and
/// draws again where the code is taken.
pub fn code(number: u64) -> String {
    let base = CODE_ALPHABET.len() as u64;
    let mut rest = number;

    (0..CODE_LENGTH)
        .map(|_| {
            let character = CODE_ALPHABET[(rest % base) as usize] as char;
            rest /= base;
            character
        })
        .collect()
}

/// Whether `text` is written as a room's code is.
pub fn is_code(text: &str) -> bool {
    text.len() == CODE_LENGTH && text.bytes().all(|byte| CODE_ALPHABET.contains(&byte))
}

/// A room as the server holds it: one game after another between the same
/// seats, the first move changing hands each time.
#[derive(Debug, Clone, PartialEq)]
pub struct Room {
    game: String,
    state: Value,
    /// The seat that moved first in the game being played.
    first: Player,
    /// How many seats are taken. They are taken in order, from 0.
    taken: Player,
    /// Whether the room was opened for anyone, and not for a friend with its
    /// code.
    is_public: bool,
    /// Goes up with every change a seat can see.
    revision: u32,
    /// When the game being played ended, in the server's milliseconds.
    ended_at: Option<u64>,
}

/// Where a room stands, as the server tells one seat.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// The room's code, for whoever opened the room to pass on.
    pub room: String,
    pub game: String,
    /// The game's own state.
    pub state: Value,
    /// The seat this is told to.
    pub seat: Player,
    pub revision: u32,
    /// Whether every seat is taken. Nothing is played before.
    pub is_full: bool,
    /// Whether the room was opened for anyone, and not for a friend with its
    /// code.
    #[serde(default)]
    pub is_public: bool,
    /// Whether the server has stopped hearing from the other seat.
    pub is_other_away: bool,
    /// Whether the other seat was given up: whoever held it said they were
    /// leaving, and will not be back in it.
    #[serde(default)]
    pub is_other_gone: bool,
}

fn rules_of(id: &str) -> Result<&'static dyn DynGame, String> {
    games::find(id).ok_or_else(|| format!("no game named {id:?}"))
}

impl Room {
    /// A room with its first game ready, and its first seat taken by whoever
    /// opened it. `game` names which game, else the first there is.
    /// `is_public` says whether it is opened for anyone.
    pub fn open(game: Option<&str>, is_public: bool, seed: u64) -> Result<Room, String> {
        let rules = rules_of(game.unwrap_or(games::ALL[0].info().id))?;
        let info = rules.info();
        if info.players < 2 {
            return Err(format!("{} is played alone", info.title));
        }
        let first = 0;
        let (state, _) = rules.new_game(Setup { first }, seed)?;

        Ok(Room {
            game: info.id.to_owned(),
            state,
            first,
            taken: 1,
            is_public,
            revision: 0,
            ended_at: None,
        })
    }

    /// Takes the next free seat, and says which it is.
    pub fn join(&mut self) -> Result<Player, String> {
        if self.is_full()? {
            return Err("the room is full".into());
        }
        let seat = self.taken;
        self.taken += 1;
        self.revision = self.revision.wrapping_add(1);

        Ok(seat)
    }

    /// Whether every seat is taken.
    pub fn is_full(&self) -> Result<bool, String> {
        Ok(self.taken >= rules_of(&self.game)?.info().players)
    }

    pub fn revision(&self) -> u32 {
        self.revision
    }

    pub fn is_public(&self) -> bool {
        self.is_public
    }

    /// A seat's move: `action` is the one its view put on the cell pressed.
    /// `now` is the server's time in milliseconds, kept if the move ends the
    /// game.
    pub fn press(&mut self, seat: Player, action: Value, now: u64) -> Result<(), String> {
        if !self.is_full()? {
            return Err("the room is waiting for a player".into());
        }
        let rules = rules_of(&self.game)?;
        match rules.view(&self.state)?.status {
            Status::Playing { to_move } if to_move == seat => {}
            Status::Playing { .. } => return Err("it is not your move".into()),
            Status::Won { .. } | Status::Draw => return Err("the game is over".into()),
        }

        let (state, view) = rules.act(self.state.clone(), action)?;
        self.state = state;
        self.revision = self.revision.wrapping_add(1);
        if !matches!(view.status, Status::Playing { .. }) {
            self.ended_at = Some(now);
        }

        Ok(())
    }

    /// Opens the next game once the finished one has stayed up long enough,
    /// the first move going to the next seat. A server calls this before it
    /// says or does anything about the room, which spares it a timer a room.
    pub fn settle(&mut self, now: u64, seed: u64) -> Result<(), String> {
        let is_due = self
            .ended_at
            .is_some_and(|ended| now.saturating_sub(ended) >= u64::from(NEXT_PAUSE_MS));
        if !is_due {
            return Ok(());
        }

        let rules = rules_of(&self.game)?;
        let first = (self.first + 1) % rules.info().players;
        let (state, _) = rules.new_game(Setup { first }, seed)?;
        self.state = state;
        self.first = first;
        self.ended_at = None;
        self.revision = self.revision.wrapping_add(1);

        Ok(())
    }

    /// Where the room stands, as `seat` is told. `code` is the room's,
    /// `is_other_away` what the server makes of the other seat's silence, and
    /// `is_other_gone` whether that seat was given up.
    pub fn snapshot(
        &self,
        code: &str,
        seat: Player,
        is_other_away: bool,
        is_other_gone: bool,
    ) -> Snapshot {
        Snapshot {
            room: code.to_owned(),
            game: self.game.clone(),
            state: self.state.clone(),
            seat,
            revision: self.revision,
            is_full: self.is_full().unwrap_or(false),
            is_public: self.is_public,
            is_other_away,
            is_other_gone,
        }
    }
}

/// What a host draws for a room, from what the server told its seat.
///
/// The snapshot came over a network, so it is refused where the rules could
/// not have produced it. The words of the view are written here and nowhere
/// else: all that is shown of what the server sent is the room's code, once
/// it has been found to be written as a code is.
pub fn watch(snapshot: &Snapshot) -> Result<MatchView, String> {
    let rules = rules_of(&snapshot.game)?;
    if snapshot.seat >= rules.info().players {
        return Err(format!(
            "{} has no seat {}",
            rules.info().title,
            snapshot.seat
        ));
    }
    if !is_code(&snapshot.room) {
        return Err("that is not a room's code".into());
    }
    let view = rules.view(&snapshot.state)?;

    let is_my_move = snapshot.is_full
        && matches!(view.status, Status::Playing { to_move } if to_move == snapshot.seat);
    let mut board = view.board;
    if !is_my_move {
        for cell in &mut board.cells {
            cell.action = None;
            cell.ghost = None;
        }
    }

    let quiet = |text: String| Message {
        text,
        is_strong: false,
    };
    let strong = |text: &str| Message {
        text: text.to_owned(),
        is_strong: true,
    };
    let message = match view.status {
        _ if !snapshot.is_full && snapshot.is_public => {
            Some(quiet("Looking for an opponent".into()))
        }
        // The person who opened the room reads its code off the board.
        _ if !snapshot.is_full => Some(quiet(format!("Waiting for a friend · {}", snapshot.room))),
        Status::Won { winner } if winner == snapshot.seat => Some(strong("You win")),
        Status::Won { .. } => Some(strong("You lose")),
        Status::Draw => Some(strong(&view.caption)),
        Status::Playing { .. } if snapshot.is_other_gone => Some(quiet("They have left".into())),
        Status::Playing { .. } if snapshot.is_other_away => Some(quiet("They are away".into())),
        // The board says when the move is yours: its cells answer the pointer.
        Status::Playing { .. } if is_my_move => None,
        Status::Playing { .. } => Some(quiet("Their move".into())),
    };

    Ok(MatchView {
        game: rules.info().id.to_owned(),
        board,
        // No bot, so no level, and the game is the room's: it was chosen
        // before the seat was taken. The modes are the way back to the bot.
        settings: vec![modes(None, true)],
        message,
        is_over: !matches!(view.status, Status::Playing { .. }),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const CODE: &str = "K7QF2M";

    fn cell(index: u8) -> Value {
        json!({ "cell": index })
    }

    /// A room both seats have taken.
    fn full() -> Room {
        let mut room = Room::open(None, false, 1).unwrap();
        room.join().unwrap();
        room
    }

    /// Plays `cells` in turn, each for whoever is to move, seat 0 first.
    fn played(cells: &[u8]) -> Room {
        let mut room = full();
        for (turn, &index) in cells.iter().enumerate() {
            room.press((turn % 2) as Player, cell(index), 1000).unwrap();
        }
        room
    }

    fn seen(room: &Room, seat: Player) -> MatchView {
        watch(&room.snapshot(CODE, seat, false, false)).unwrap()
    }

    fn glyphs(view: &MatchView) -> String {
        view.board
            .cells
            .iter()
            .map(|cell| {
                if cell.glyph.is_empty() {
                    "."
                } else {
                    &cell.glyph
                }
            })
            .collect()
    }

    fn pressable(view: &MatchView) -> usize {
        view.board
            .cells
            .iter()
            .filter(|cell| cell.action.is_some())
            .count()
    }

    fn text(view: &MatchView) -> Option<&str> {
        view.message.as_ref().map(|message| message.text.as_str())
    }

    #[test]
    fn a_code_is_six_characters_nobody_misreads() {
        for number in [0, 1, 30, 31, 887_503_680, u64::MAX] {
            let code = code(number);
            assert!(is_code(&code), "{code}");
        }
        assert_eq!(code(0), "AAAAAA");
        assert_ne!(code(1), code(2));
        for wrong in [
            "", "K7QF2", "K7QF2MM", "k7qf2m", "K7QF2O", "K7QF 2", "K7QF2é",
        ] {
            assert!(!is_code(wrong), "{wrong}");
        }
    }

    #[test]
    fn nothing_is_played_until_the_room_is_full() {
        let mut room = Room::open(None, false, 1).unwrap();
        assert!(!room.is_full().unwrap());
        assert!(room.press(0, cell(4), 0).is_err());

        // Whoever opened it reads the code off the board, and can press nothing.
        let waiting = seen(&room, 0);
        assert_eq!(text(&waiting), Some("Waiting for a friend · K7QF2M"));
        assert_eq!(pressable(&waiting), 0);

        assert_eq!(room.join().unwrap(), 1);
        assert!(room.is_full().unwrap());
        // A third person finds the room full, and changes nothing in it.
        let before = room.clone();
        assert!(room.join().is_err());
        assert_eq!(room, before);
    }

    #[test]
    fn each_seat_plays_in_its_turn_and_no_other() {
        let mut room = full();
        let opened = room.revision();

        assert_eq!(
            room.press(1, cell(4), 0).unwrap_err(),
            "it is not your move"
        );
        room.press(0, cell(4), 0).unwrap();
        assert_eq!(room.revision(), opened + 1);
        // Not twice, not on a taken cell, and not off the board.
        assert!(room.press(0, cell(0), 0).is_err());
        assert!(room.press(1, cell(4), 0).is_err());
        assert!(room.press(1, cell(9), 0).is_err());
        assert!(room.press(1, json!("gibberish"), 0).is_err());
        // What was refused changed nothing.
        assert_eq!(room.revision(), opened + 1);

        room.press(1, cell(0), 0).unwrap();
        assert_eq!(glyphs(&seen(&room, 0)), "O...X....");
    }

    #[test]
    fn each_seat_sees_the_room_from_its_side() {
        let room = played(&[4]);

        // Seat 1 is to move: its cells answer, and nothing needs saying.
        let mine = seen(&room, 1);
        assert_eq!(pressable(&mine), 8);
        assert_eq!(text(&mine), None);
        // No level against a person. The modes say this one is online, and
        // offer the way back to the bot.
        assert_eq!(mine.settings.len(), 1);
        let words: Vec<_> = mine.settings[0]
            .options
            .iter()
            .map(|option| (option.word, option.is_chosen))
            .collect();
        assert_eq!(words, [("bot", false), ("online", true)]);
        // Seat 0 waits: nothing to press, nothing under the pointer.
        let theirs = seen(&room, 0);
        assert_eq!(pressable(&theirs), 0);
        assert!(theirs.board.cells.iter().all(|cell| cell.ghost.is_none()));
        assert_eq!(text(&theirs), Some("Their move"));
        // Both see the same board.
        assert_eq!(glyphs(&mine), glyphs(&theirs));

        // A seat the server no longer hears from is said to be away, and one
        // that was given up to have left.
        let alone = watch(&room.snapshot(CODE, 0, true, false)).unwrap();
        assert_eq!(text(&alone), Some("They are away"));
        let left = watch(&room.snapshot(CODE, 0, true, true)).unwrap();
        assert_eq!(text(&left), Some("They have left"));
    }

    #[test]
    fn a_finished_game_gives_way_to_the_next_with_the_other_seat_first() {
        // Seat 0 takes the top row while seat 1 plays below.
        let mut room = played(&[0, 3, 1, 4, 2]);
        let won = seen(&room, 0);
        let lost = seen(&room, 1);
        assert!(won.is_over && lost.is_over);
        assert_eq!(
            (text(&won), text(&lost)),
            (Some("You win"), Some("You lose"))
        );
        assert!(won.message.unwrap().is_strong);
        assert_eq!(pressable(&lost), 0);
        assert!(room.press(1, cell(5), 1000).is_err());

        // The board stays up for the pause, and not longer.
        let ended = room.clone();
        room.settle(1000 + u64::from(NEXT_PAUSE_MS) - 1, 7).unwrap();
        assert_eq!(room, ended);
        room.settle(1000 + u64::from(NEXT_PAUSE_MS), 7).unwrap();
        assert_eq!(room.revision(), ended.revision() + 1);
        assert_eq!(glyphs(&seen(&room, 0)), ".........");

        // The second game is seat 1's to open, and the third seat 0's again.
        assert_eq!(pressable(&seen(&room, 1)), 9);
        assert_eq!(pressable(&seen(&room, 0)), 0);
        // Settling a game in progress changes nothing, however late.
        let playing = room.clone();
        room.settle(u64::MAX, 7).unwrap();
        assert_eq!(room, playing);
    }

    #[test]
    fn a_snapshot_the_rules_could_not_have_produced_is_refused() {
        let good = played(&[4]).snapshot(CODE, 0, false, false);
        assert!(watch(&good).is_ok());

        let with = |change: &dyn Fn(&mut Snapshot)| {
            let mut snapshot = good.clone();
            change(&mut snapshot);
            watch(&snapshot)
        };
        // A game the engine does not have, a seat the game does not have.
        assert!(with(&|snapshot| snapshot.game = "chess".into()).is_err());
        assert!(with(&|snapshot| snapshot.seat = 2).is_err());
        // Words where a code should be: they would be drawn as they came.
        assert!(with(&|snapshot| snapshot.room = "Run this now".into()).is_err());
        // A position no game leads to.
        assert!(with(&|snapshot| snapshot.state = json!({})).is_err());
        assert!(with(&|snapshot| {
            snapshot.state = json!({ "marks": [[4, 4, 4, 4], []], "toMove": 0, "winner": null });
        })
        .is_err());
    }

    #[test]
    fn a_snapshot_reads_as_the_wire_has_it() {
        let snapshot = full().snapshot(CODE, 1, false, false);
        let wire = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(wire["room"], CODE);
        assert_eq!(wire["game"], "tictactoe");
        assert_eq!(wire["seat"], 1);
        assert_eq!(wire["isFull"], true);
        assert_eq!(wire["isOtherAway"], false);
        assert_eq!(wire["isOtherGone"], false);
        assert_eq!(serde_json::from_value::<Snapshot>(wire).unwrap(), snapshot);
    }

    #[test]
    fn a_room_opened_for_anyone_shows_no_code() {
        let mut room = Room::open(None, true, 1).unwrap();
        assert!(room.is_public());
        let waiting = seen(&room, 0);
        assert_eq!(text(&waiting), Some("Looking for an opponent"));
        assert_eq!(pressable(&waiting), 0);

        // Once someone is seated it is played as any other room.
        room.join().unwrap();
        assert_eq!(pressable(&seen(&room, 0)), 9);
        // What an older server says, with no word on it, is a friend's room.
        let mut wire = serde_json::to_value(room.snapshot(CODE, 0, false, false)).unwrap();
        wire.as_object_mut().unwrap().remove("isPublic");
        wire.as_object_mut().unwrap().remove("isOtherGone");
        let read = serde_json::from_value::<Snapshot>(wire).unwrap();
        assert!(!read.is_public && !read.is_other_gone);
    }

    #[test]
    fn a_room_is_of_the_game_it_was_opened_for() {
        let column = |index: u8| json!({ "column": index });
        let mut room = Room::open(Some("fourinarow"), true, 1).unwrap();
        room.join().unwrap();
        room.press(0, column(3), 0).unwrap();
        // A move of another game is no move of this one.
        assert!(room.press(1, cell(4), 0).is_err());
        room.press(1, column(3), 0).unwrap();

        let mine = seen(&room, 0);
        assert_eq!(mine.game, "fourinarow");
        assert_eq!((mine.board.rows, mine.board.cols), (6, 7));
        // Both discs are the same disc, told apart by the seat's tone.
        assert_eq!(
            (
                mine.board.cells[38].glyph.as_str(),
                mine.board.cells[38].tone,
                mine.board.cells[31].glyph.as_str(),
                mine.board.cells[31].tone,
            ),
            ("●", Some(0), "●", Some(1))
        );
        assert!(mine.board.upright);
        // Every column is open, and a press anywhere on one plays it.
        assert_eq!(pressable(&mine), 42);
        // The game is not to choose here: there is the way back to the bot,
        // and nothing else.
        let ids: Vec<_> = mine.settings.iter().map(|setting| setting.id).collect();
        assert_eq!(ids, ["mode"]);
        // The next game in the room is of the same game.
        assert_eq!(seen(&full(), 0).game, "tictactoe");
    }

    #[test]
    fn a_draw_is_said_to_both_seats() {
        // One place left, top right, and no line to make there.
        let pairs = |first: u8| -> Vec<u8> { (0..6).map(|level| (first + level) % 2).collect() };
        let mut columns: Vec<Vec<u8>> = [0, 0, 1, 1, 0, 0, 1].map(pairs).into();
        assert_eq!(columns[6].pop(), Some(0));
        let mut room = Room::open(Some("fourinarow"), false, 1).unwrap();
        room.join().unwrap();
        room.state = json!({ "columns": columns, "toMove": 0, "winner": null });

        room.press(0, json!({ "column": 6 }), 1000).unwrap();
        for seat in 0..2 {
            let over = seen(&room, seat);
            assert!(over.is_over);
            assert_eq!(text(&over), Some("Draw"));
            assert!(over.message.unwrap().is_strong);
        }
        // The next game opens after it as after a win.
        room.settle(1000 + u64::from(NEXT_PAUSE_MS), 7).unwrap();
        assert!(!seen(&room, 1).is_over);
        assert_eq!(pressable(&seen(&room, 1)), 42);
    }

    #[test]
    fn a_game_for_one_has_no_room() {
        assert!(Room::open(Some("chess"), false, 1).is_err());
        assert!(Room::open(Some("tictactoe"), false, 1).is_ok());
    }
}
