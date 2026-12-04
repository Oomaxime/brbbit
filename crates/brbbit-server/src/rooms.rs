//! The rooms the server holds, and who may do what in them.
//!
//! The rules of a room are the engine's ([`brbbit_core::room`]). What is kept
//! here is what only a server has: the key that opens each seat, when each
//! seat was last heard from, and how many rooms there may be.
//!
//! Nothing here reads a clock or draws a number: both are handed in, so a
//! test says what time it is and what is drawn.

use std::collections::HashMap;

use brbbit_core::game::Player;
use brbbit_core::games;
use brbbit_core::room::{self, Room, Snapshot};
use serde_json::Value;

/// How much the server will hold, and for how long.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// How many rooms at once. A room is a few hundred bytes: this is a
    /// ceiling on what a flood can make the server keep, not on memory.
    pub rooms: usize,
    /// How long a room is kept after the last word from any of its seats.
    pub idle_ms: u64,
    /// How long a seat may stay silent before the others are told it is away.
    pub away_ms: u64,
    /// How long a room is kept with nothing happening in it, however often
    /// it is asked about: a board left open and forgotten goes on asking.
    pub quiet_ms: u64,
    /// How lately someone waiting for an opponent must have been heard from
    /// to be given one. A board asks every second or two: past this, whoever
    /// was waiting has closed theirs.
    pub fresh_ms: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            rooms: 5_000,
            idle_ms: 10 * 60 * 1000,
            away_ms: 15 * 1000,
            quiet_ms: 30 * 60 * 1000,
            fresh_ms: 6 * 1000,
        }
    }
}

/// Why the server will not do what it was asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// No room has this code: it never did, or it was dropped.
    NoRoom,
    /// The key opens no seat in the room.
    NoSeat,
    /// The server holds as many rooms as it will.
    Full,
    /// The room, or the rules of its game, will not have it.
    Refused(String),
}

/// What someone who takes a seat is handed.
#[derive(Debug, Clone, PartialEq)]
pub struct Entered {
    /// The seat's key: whoever holds it plays for the seat.
    pub key: String,
    pub snapshot: Snapshot,
}

struct Seat {
    key: String,
    /// What whoever asked for the seat named their asking with, if anything.
    ticket: Option<String>,
    /// When the server last heard from the seat, in its milliseconds.
    heard: u64,
    has_left: bool,
}

struct Held {
    room: Room,
    /// One for each seat taken, in the order they were.
    seats: Vec<Seat>,
    /// When something last happened in the room: a seat taken, a move, a new
    /// game.
    changed: u64,
}

impl Held {
    fn seat_of(&self, key: &str) -> Option<usize> {
        self.seats.iter().position(|seat| is_same(&seat.key, key))
    }

    /// Whether a seat other than `seat` has left or gone quiet.
    fn is_other_away(&self, seat: usize, now: u64, limits: &Limits) -> bool {
        self.seats.iter().enumerate().any(|(index, other)| {
            index != seat && (other.has_left || now.saturating_sub(other.heard) > limits.away_ms)
        })
    }

    /// Whether a seat other than `seat` was given up.
    fn is_other_gone(&self, seat: usize) -> bool {
        self.seats
            .iter()
            .enumerate()
            .any(|(index, other)| index != seat && other.has_left)
    }

    fn told(&self, code: &str, seat: usize, now: u64, limits: &Limits) -> Snapshot {
        self.room.snapshot(
            code,
            seat as Player,
            self.is_other_away(seat, now, limits),
            self.is_other_gone(seat),
        )
    }

    /// Does `change` to the room, and notes the time where it changed it.
    fn doing(
        &mut self,
        now: u64,
        change: impl FnOnce(&mut Room) -> Result<(), String>,
    ) -> Result<(), Refusal> {
        let before = self.room.revision();
        change(&mut self.room).map_err(Refusal::Refused)?;
        if self.room.revision() != before {
            self.changed = now;
        }

        Ok(())
    }
}

/// Compares two keys without stopping at the first byte that differs, so
/// that how long it takes says nothing of how much of a guess was right.
fn is_same(key: &str, other: &str) -> bool {
    key.len() == other.len()
        && key
            .bytes()
            .zip(other.bytes())
            .fold(0, |differences, (a, b)| differences | (a ^ b))
            == 0
}

/// A key nobody guesses: 128 bits, drawn by the caller.
fn new_key(draw: &mut dyn FnMut() -> u64) -> String {
    format!("{:016x}{:016x}", draw(), draw())
}

#[derive(Default)]
pub struct Rooms {
    held: HashMap<String, Held>,
    /// For each game, by its id, the room of whoever is waiting for anyone
    /// to play it against, if someone is. One a game is enough: the next
    /// person to ask for that game is seated in it.
    waiting: HashMap<&'static str, String>,
    /// The room each ticket was seated in. A request for a seat may reach the
    /// server more than once, sent again by whatever carries it: one that
    /// names its asking with a ticket is given the one seat however often it
    /// arrives.
    tickets: HashMap<String, String>,
    limits: Limits,
}

impl Rooms {
    pub fn new(limits: Limits) -> Rooms {
        Rooms {
            held: HashMap::new(),
            waiting: HashMap::new(),
            tickets: HashMap::new(),
            limits,
        }
    }

    pub fn count(&self) -> usize {
        self.held.len()
    }

    /// Opens a room for a friend to join with its code, and seats whoever
    /// asked in it.
    pub fn open(
        &mut self,
        game: Option<&str>,
        ticket: Option<&str>,
        now: u64,
        draw: &mut dyn FnMut() -> u64,
    ) -> Result<Entered, Refusal> {
        if let Some(seated) = self.seated(ticket, None, now) {
            return Ok(seated);
        }
        self.open_as(game, false, ticket, now, draw)
    }

    /// Seats whoever asked across from someone, whoever that is: in the room
    /// of a person who is waiting to play the same game, if one is, else in a
    /// new room where they wait in turn. `game` names the game, else it is
    /// the first there is.
    pub fn meet(
        &mut self,
        game: Option<&str>,
        ticket: Option<&str>,
        now: u64,
        draw: &mut dyn FnMut() -> u64,
    ) -> Result<Entered, Refusal> {
        if let Some(seated) = self.seated(ticket, None, now) {
            return Ok(seated);
        }
        let limits = self.limits;
        // The game's own name for itself, so that what is kept is one of a
        // few known words and never what a request wrote.
        let wanted = match game {
            Some(id) => {
                games::find(id).ok_or_else(|| Refusal::Refused(format!("no game named {id:?}")))?
            }
            None => games::ALL[0],
        }
        .info()
        .id;
        if let Some(code) = self.waiting.remove(wanted) {
            // Still there: the room is held, has a seat free, and the one in
            // it has just been heard from.
            let is_there = self.held.get(&code).is_some_and(|held| {
                !held.room.is_full().unwrap_or(true)
                    && held.seats.iter().all(|seat| {
                        !seat.has_left && now.saturating_sub(seat.heard) <= limits.fresh_ms
                    })
            });
            if is_there {
                return self.join(&code, ticket, now, draw);
            }
        }

        let entered = self.open_as(Some(wanted), true, ticket, now, draw)?;
        self.waiting.insert(wanted, entered.snapshot.room.clone());

        Ok(entered)
    }

    /// The seat already given to this ticket, if one was: the same key, and
    /// where its room stands now. `code` narrows it to one room.
    fn seated(&mut self, ticket: Option<&str>, code: Option<&str>, now: u64) -> Option<Entered> {
        let limits = self.limits;
        let room = self.tickets.get(ticket?)?;
        if code.is_some_and(|code| code != room) {
            return None;
        }
        let held = self.held.get_mut(room)?;
        let seat = held
            .seats
            .iter()
            .position(|seat| seat.ticket.as_deref() == ticket)?;
        held.seats[seat].heard = now;

        Some(Entered {
            key: held.seats[seat].key.clone(),
            snapshot: held.told(room, seat, now, &limits),
        })
    }

    fn open_as(
        &mut self,
        game: Option<&str>,
        is_public: bool,
        ticket: Option<&str>,
        now: u64,
        draw: &mut dyn FnMut() -> u64,
    ) -> Result<Entered, Refusal> {
        if self.held.len() >= self.limits.rooms {
            return Err(Refusal::Full);
        }
        let room = Room::open(game, is_public, draw()).map_err(Refusal::Refused)?;
        // A code already taken is drawn again. With far fewer rooms than
        // codes that is rare, and a source that keeps drawing the same one is
        // not waited on for ever.
        let code = (0..16)
            .map(|_| room::code(draw()))
            .find(|code| !self.held.contains_key(code))
            .ok_or(Refusal::Full)?;
        let key = new_key(draw);
        let held = Held {
            room,
            seats: vec![Seat {
                key: key.clone(),
                ticket: ticket.map(str::to_owned),
                heard: now,
                has_left: false,
            }],
            changed: now,
        };
        let snapshot = held.told(&code, 0, now, &self.limits);
        if let Some(ticket) = ticket {
            self.tickets.insert(ticket.to_owned(), code.clone());
        }
        self.held.insert(code, held);

        Ok(Entered { key, snapshot })
    }

    /// Seats whoever asked in the room of this code.
    pub fn join(
        &mut self,
        code: &str,
        ticket: Option<&str>,
        now: u64,
        draw: &mut dyn FnMut() -> u64,
    ) -> Result<Entered, Refusal> {
        if let Some(seated) = self.seated(ticket, Some(code), now) {
            return Ok(seated);
        }
        let limits = self.limits;
        let held = self.held.get_mut(code).ok_or(Refusal::NoRoom)?;
        let seat = held.room.join().map_err(Refusal::Refused)? as usize;
        held.changed = now;
        let key = new_key(draw);
        held.seats.push(Seat {
            key: key.clone(),
            ticket: ticket.map(str::to_owned),
            heard: now,
            has_left: false,
        });
        if let Some(ticket) = ticket {
            self.tickets.insert(ticket.to_owned(), code.to_owned());
        }

        Ok(Entered {
            key,
            snapshot: held.told(code, seat, now, &limits),
        })
    }

    /// Where the room stands, for the seat `key` opens. Asking is also how a
    /// seat says it is still there.
    pub fn look(
        &mut self,
        code: &str,
        key: &str,
        now: u64,
        draw: &mut dyn FnMut() -> u64,
    ) -> Result<Snapshot, Refusal> {
        let limits = self.limits;
        let (held, seat) = self.heard(code, key, now)?;
        let seed = draw();
        held.doing(now, |room| room.settle(now, seed))?;

        Ok(held.told(code, seat, now, &limits))
    }

    /// A move by the seat `key` opens.
    pub fn press(
        &mut self,
        code: &str,
        key: &str,
        action: Value,
        now: u64,
        draw: &mut dyn FnMut() -> u64,
    ) -> Result<Snapshot, Refusal> {
        let limits = self.limits;
        let (held, seat) = self.heard(code, key, now)?;
        let seed = draw();
        held.doing(now, |room| room.settle(now, seed))?;
        held.doing(now, |room| room.press(seat as Player, action, now))?;

        Ok(held.told(code, seat, now, &limits))
    }

    /// The seat `key` opens is given up. The room goes with its last seat.
    pub fn leave(&mut self, code: &str, key: &str) -> Result<(), Refusal> {
        let held = self.held.get_mut(code).ok_or(Refusal::NoRoom)?;
        let seat = held.seat_of(key).ok_or(Refusal::NoSeat)?;
        held.seats[seat].has_left = true;
        if held.seats.iter().all(|seat| seat.has_left) {
            self.held.remove(code);
            self.tickets.retain(|_, room| room != code);
        }

        Ok(())
    }

    /// Drops the rooms nobody has been heard in for too long, and those in
    /// which nothing has happened for longer still.
    pub fn sweep(&mut self, now: u64) {
        let limits = self.limits;
        self.held.retain(|_, held| {
            let is_heard = held
                .seats
                .iter()
                .any(|seat| now.saturating_sub(seat.heard) <= limits.idle_ms);
            is_heard && now.saturating_sub(held.changed) <= limits.quiet_ms
        });
        // A ticket is forgotten with its room.
        let held = &self.held;
        self.tickets.retain(|_, room| held.contains_key(room));
    }

    /// The room and the seat `key` opens in it, the seat marked as heard from.
    fn heard(&mut self, code: &str, key: &str, now: u64) -> Result<(&mut Held, usize), Refusal> {
        let held = self.held.get_mut(code).ok_or(Refusal::NoRoom)?;
        let seat = held.seat_of(key).ok_or(Refusal::NoSeat)?;
        held.seats[seat].heard = now;
        held.seats[seat].has_left = false;

        Ok((held, seat))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// Numbers that are never the same twice, and the same in every run.
    fn counter() -> impl FnMut() -> u64 {
        let mut next = 1000;
        move || {
            next += 1;
            next
        }
    }

    fn cell(index: u8) -> Value {
        json!({ "cell": index })
    }

    /// A room with both seats taken: its code, and the two keys.
    fn pair(rooms: &mut Rooms, draw: &mut dyn FnMut() -> u64) -> (String, String, String) {
        let opened = rooms.open(None, None, 0, draw).unwrap();
        let code = opened.snapshot.room.clone();
        let joined = rooms.join(&code, None, 0, draw).unwrap();
        (code, opened.key, joined.key)
    }

    #[test]
    fn a_room_is_opened_joined_and_played_in_turn() {
        let mut draw = counter();
        let mut rooms = Rooms::default();

        let opened = rooms.open(None, None, 0, &mut draw).unwrap();
        let code = opened.snapshot.room.clone();
        assert!(room::is_code(&code));
        assert_eq!((opened.snapshot.seat, opened.snapshot.is_full), (0, false));

        let joined = rooms.join(&code, None, 0, &mut draw).unwrap();
        assert_eq!((joined.snapshot.seat, joined.snapshot.is_full), (1, true));
        assert_ne!(opened.key, joined.key);
        assert_eq!(opened.key.len(), 32);

        // Each key plays for its own seat, in its turn.
        let wrong = rooms.press(&code, &joined.key, cell(4), 0, &mut draw);
        assert_eq!(wrong, Err(Refusal::Refused("it is not your move".into())));
        let played = rooms
            .press(&code, &opened.key, cell(4), 0, &mut draw)
            .unwrap();
        assert_eq!(played.revision, joined.snapshot.revision + 1);
        // The other seat sees the move when it next looks.
        let seen = rooms.look(&code, &joined.key, 0, &mut draw).unwrap();
        assert_eq!(seen.state, played.state);
        assert_eq!(seen.seat, 1);
    }

    #[test]
    fn a_key_opens_one_seat_of_one_room() {
        let mut draw = counter();
        let mut rooms = Rooms::default();
        let (code, first, _) = pair(&mut rooms, &mut draw);
        let (other, _, _) = pair(&mut rooms, &mut draw);

        assert_eq!(
            rooms.look("AAAAAA", &first, 0, &mut draw),
            Err(Refusal::NoRoom)
        );
        assert_eq!(
            rooms.look(&code, "not a key", 0, &mut draw),
            Err(Refusal::NoSeat)
        );
        assert_eq!(rooms.look(&code, "", 0, &mut draw), Err(Refusal::NoSeat));
        // A key of one room is no key of another.
        assert_eq!(
            rooms.press(&other, &first, cell(4), 0, &mut draw),
            Err(Refusal::NoSeat)
        );
        // And a third person finds the room full.
        assert_eq!(
            rooms.join(&code, None, 0, &mut draw),
            Err(Refusal::Refused("the room is full".into()))
        );
    }

    #[test]
    fn a_seat_that_goes_quiet_is_away_until_it_is_heard_again() {
        let mut draw = counter();
        let mut rooms = Rooms::default();
        let (code, first, second) = pair(&mut rooms, &mut draw);
        let away = Limits::default().away_ms;

        assert!(
            !rooms
                .look(&code, &first, away, &mut draw)
                .unwrap()
                .is_other_away
        );
        assert!(
            rooms
                .look(&code, &first, away + 1, &mut draw)
                .unwrap()
                .is_other_away
        );
        // The quiet seat looks again: it is back, and the other has been
        // heard from all along.
        assert!(
            !rooms
                .look(&code, &second, away + 2, &mut draw)
                .unwrap()
                .is_other_away
        );
        assert!(
            !rooms
                .look(&code, &first, away + 3, &mut draw)
                .unwrap()
                .is_other_away
        );

        // Quiet is not gone: nobody has said they were leaving.
        let quiet = rooms.look(&code, &first, away + 3, &mut draw).unwrap();
        assert!(!quiet.is_other_gone);
        // A seat that says it leaves is away at once, and gone for good. The
        // room is kept for the one who stays, who is told.
        rooms.leave(&code, &second).unwrap();
        let told = rooms.look(&code, &first, away + 4, &mut draw).unwrap();
        assert!(told.is_other_away && told.is_other_gone);
        // When the last seat leaves, the room goes.
        rooms.leave(&code, &first).unwrap();
        assert_eq!(rooms.count(), 0);
        assert_eq!(rooms.leave(&code, &first), Err(Refusal::NoRoom));
    }

    #[test]
    fn a_finished_game_gives_way_to_the_next_when_a_seat_next_asks() {
        let mut draw = counter();
        let mut rooms = Rooms::default();
        let (code, first, second) = pair(&mut rooms, &mut draw);

        // The first seat takes the top row while the second plays below.
        for (turn, index) in [0, 3, 1, 4, 2].into_iter().enumerate() {
            let key = if turn % 2 == 0 { &first } else { &second };
            rooms
                .press(&code, key, cell(index), 100, &mut draw)
                .unwrap();
        }
        let over = rooms.look(&code, &second, 200, &mut draw).unwrap();
        assert_eq!(over.state["winner"], 0);

        // Long after, whoever asks first finds the next game open, and it is
        // the second seat's to start.
        let next = rooms.look(&code, &first, 60_000, &mut draw).unwrap();
        assert_eq!(next.revision, over.revision + 1);
        assert_eq!(next.state["winner"], Value::Null);
        assert_eq!(next.state["toMove"], 1);
    }

    #[test]
    fn the_server_holds_so_many_rooms_and_drops_the_idle_ones() {
        let mut draw = counter();
        let limits = Limits {
            rooms: 2,
            ..Limits::default()
        };
        let mut rooms = Rooms::new(limits);

        let old = rooms.open(None, None, 0, &mut draw).unwrap();
        let kept = rooms.open(None, None, 0, &mut draw).unwrap();
        assert_eq!(rooms.open(None, None, 0, &mut draw), Err(Refusal::Full));
        // A game the engine does not have is refused before a room is made.
        assert!(matches!(
            Rooms::default().open(Some("chess"), None, 0, &mut draw),
            Err(Refusal::Refused(_))
        ));

        // One room is still asked about, the other is not.
        let later = limits.idle_ms + 1;
        rooms
            .look(&kept.snapshot.room, &kept.key, later, &mut draw)
            .unwrap();
        rooms.sweep(later);
        assert_eq!(rooms.count(), 1);
        assert_eq!(
            rooms.look(&old.snapshot.room, &old.key, later, &mut draw),
            Err(Refusal::NoRoom)
        );
        // There is room again.
        assert!(rooms.open(None, None, later, &mut draw).is_ok());
    }

    #[test]
    fn whoever_asks_for_an_opponent_is_seated_across_from_whoever_was_waiting() {
        let mut draw = counter();
        let mut rooms = Rooms::default();

        // Nobody is waiting: the first waits, in a room of their own.
        let first = rooms.meet(None, None, 0, &mut draw).unwrap();
        assert_eq!((first.snapshot.seat, first.snapshot.is_full), (0, false));
        assert!(first.snapshot.is_public);
        // The second is seated across from them, and they play.
        let second = rooms.meet(None, None, 1000, &mut draw).unwrap();
        assert_eq!(second.snapshot.room, first.snapshot.room);
        assert_eq!((second.snapshot.seat, second.snapshot.is_full), (1, true));
        assert_eq!(rooms.count(), 1);
        rooms
            .press(&first.snapshot.room, &first.key, cell(4), 1000, &mut draw)
            .unwrap();

        // The third finds nobody waiting, and waits in turn.
        let third = rooms.meet(None, None, 2000, &mut draw).unwrap();
        assert_ne!(third.snapshot.room, first.snapshot.room);
        assert!(!third.snapshot.is_full);
        assert_eq!(rooms.count(), 2);

        // A room opened for a friend is not one to be seated in by chance.
        let mut rooms = Rooms::default();
        let friends = rooms.open(None, None, 0, &mut draw).unwrap();
        assert!(!friends.snapshot.is_public);
        let stranger = rooms.meet(None, None, 0, &mut draw).unwrap();
        assert_ne!(stranger.snapshot.room, friends.snapshot.room);
    }

    #[test]
    fn strangers_are_seated_together_only_for_the_same_game() {
        let mut draw = counter();
        let mut rooms = Rooms::default();
        let four = Some("fourinarow");

        // One waits for each game: neither is seated across from the other.
        let first = rooms.meet(None, None, 0, &mut draw).unwrap();
        let other = rooms.meet(four, None, 10, &mut draw).unwrap();
        assert_eq!(first.snapshot.game, "tictactoe");
        assert_eq!(other.snapshot.game, "fourinarow");
        assert_ne!(other.snapshot.room, first.snapshot.room);
        assert!(!first.snapshot.is_full && !other.snapshot.is_full);

        // Whoever comes next is seated at the game they asked for, by its
        // name or by saying nothing, which is the first game.
        let third = rooms.meet(four, None, 20, &mut draw).unwrap();
        assert_eq!(third.snapshot.room, other.snapshot.room);
        assert!(third.snapshot.is_full);
        let fourth = rooms.meet(Some("tictactoe"), None, 30, &mut draw).unwrap();
        assert_eq!(fourth.snapshot.room, first.snapshot.room);
        assert_eq!(rooms.count(), 2);
        // They play it: a disc in a column, not a mark on a cell.
        let code = other.snapshot.room.clone();
        assert!(rooms
            .press(&code, &other.key, cell(4), 40, &mut draw)
            .is_err());
        let played = rooms
            .press(&code, &other.key, json!({ "column": 3 }), 40, &mut draw)
            .unwrap();
        assert_eq!(played.state["columns"][3], json!([0]));

        // A game the engine does not have seats nobody, and keeps nothing.
        assert!(matches!(
            rooms.meet(Some("chess"), None, 50, &mut draw),
            Err(Refusal::Refused(_))
        ));
        assert_eq!(rooms.count(), 2);
        // A room opened for a friend is of the game asked for, too.
        let friends = rooms.open(four, None, 60, &mut draw).unwrap();
        assert_eq!(friends.snapshot.game, "fourinarow");
    }

    #[test]
    fn a_request_that_arrives_three_times_is_given_one_seat() {
        let mut draw = counter();
        let mut rooms = Rooms::default();

        // Someone is waiting. One click on the other side reaches the server
        // three times over, as it once did: it is seated once, across from
        // the one who waits, and the room where they play is the only one.
        let waiting = rooms
            .meet(None, Some("ticket-of-the-first"), 0, &mut draw)
            .unwrap();
        let first = rooms
            .meet(None, Some("ticket-of-the-second"), 10, &mut draw)
            .unwrap();
        let again = rooms
            .meet(None, Some("ticket-of-the-second"), 11, &mut draw)
            .unwrap();
        let third = rooms
            .meet(None, Some("ticket-of-the-second"), 12, &mut draw)
            .unwrap();
        assert_eq!(first.snapshot.room, waiting.snapshot.room);
        assert_eq!(
            (again.key.as_str(), third.key.as_str()),
            (first.key.as_str(), first.key.as_str())
        );
        assert_eq!(again.snapshot.room, first.snapshot.room);
        assert_eq!(rooms.count(), 1);
        // And the two play each other.
        let code = waiting.snapshot.room.clone();
        rooms
            .press(&code, &waiting.key, cell(4), 20, &mut draw)
            .unwrap();
        let seen = rooms.look(&code, &third.key, 21, &mut draw).unwrap();
        assert_eq!(seen.state["marks"], json!([[4], []]));

        // The same holds for opening a room and for joining one.
        let opened = rooms
            .open(None, Some("ticket-of-a-host"), 0, &mut draw)
            .unwrap();
        let reopened = rooms
            .open(None, Some("ticket-of-a-host"), 1, &mut draw)
            .unwrap();
        assert_eq!(
            (&reopened.key, &reopened.snapshot.room),
            (&opened.key, &opened.snapshot.room)
        );
        let room = opened.snapshot.room.clone();
        let joined = rooms
            .join(&room, Some("ticket-of-a-guest"), 2, &mut draw)
            .unwrap();
        let rejoined = rooms
            .join(&room, Some("ticket-of-a-guest"), 3, &mut draw)
            .unwrap();
        assert_eq!(rejoined.key, joined.key);
        assert!(rejoined.snapshot.is_full);
        // A ticket seats in the room it was used for, and in no other.
        let other = rooms.open(None, None, 0, &mut draw).unwrap();
        let elsewhere = rooms.join(
            &other.snapshot.room,
            Some("ticket-of-a-guest"),
            4,
            &mut draw,
        );
        assert_ne!(elsewhere.unwrap().snapshot.room, room);

        // Another asking is another ticket, and another seat.
        let next = rooms
            .meet(None, Some("ticket-of-someone-else"), 30, &mut draw)
            .unwrap();
        assert_ne!(next.snapshot.room, code);

        // A ticket is forgotten with its room.
        rooms.leave(&code, &waiting.key).unwrap();
        rooms.leave(&code, &first.key).unwrap();
        let later = rooms
            .meet(None, Some("ticket-of-the-second"), 40, &mut draw)
            .unwrap();
        assert_ne!(later.key, first.key);
    }

    #[test]
    fn nobody_is_seated_across_from_someone_who_has_gone() {
        let mut draw = counter();
        let limits = Limits::default();

        // Whoever was waiting has stopped asking: their board is closed.
        let mut rooms = Rooms::new(limits);
        let gone = rooms.meet(None, None, 0, &mut draw).unwrap();
        let later = limits.fresh_ms + 1;
        let next = rooms.meet(None, None, later, &mut draw).unwrap();
        assert_ne!(next.snapshot.room, gone.snapshot.room);
        assert!(!next.snapshot.is_full);
        // The one now waiting is still asking, and is given the next person.
        rooms
            .look(&next.snapshot.room, &next.key, later + 1000, &mut draw)
            .unwrap();
        let met = rooms.meet(None, None, later + 2000, &mut draw).unwrap();
        assert_eq!(met.snapshot.room, next.snapshot.room);

        // Whoever was waiting gave up and said so: the room went with them.
        let mut rooms = Rooms::new(limits);
        let left = rooms.meet(None, None, 0, &mut draw).unwrap();
        rooms.leave(&left.snapshot.room, &left.key).unwrap();
        let alone = rooms.meet(None, None, 100, &mut draw).unwrap();
        assert_ne!(alone.snapshot.room, left.snapshot.room);
        assert!(!alone.snapshot.is_full);
    }

    #[test]
    fn a_room_where_nothing_happens_is_dropped_however_often_it_is_asked_about() {
        let mut draw = counter();
        let limits = Limits::default();
        let mut rooms = Rooms::new(limits);
        let (code, first, second) = pair(&mut rooms, &mut draw);

        // A board left open goes on asking, every few seconds, for half an
        // hour. Nothing is played.
        let mut now = 0;
        while now <= limits.quiet_ms {
            rooms.look(&code, &first, now, &mut draw).unwrap();
            rooms.sweep(now);
            assert_eq!(rooms.count(), 1);
            now += 5_000;
        }
        rooms.look(&code, &first, now, &mut draw).unwrap();
        rooms.sweep(now);
        assert_eq!(rooms.count(), 0);

        // A move is something happening: the room is kept from then.
        let (code, first, _) = pair(&mut rooms, &mut draw);
        rooms
            .press(&code, &first, cell(4), now + limits.quiet_ms, &mut draw)
            .unwrap();
        rooms.sweep(now + limits.quiet_ms + 1);
        assert_eq!(rooms.count(), 1);
        let _ = second;
    }

    #[test]
    fn a_source_that_draws_one_code_again_and_again_is_not_waited_on() {
        let mut same = || 7;
        let mut rooms = Rooms::default();
        assert!(rooms.open(None, None, 0, &mut same).is_ok());
        assert_eq!(rooms.open(None, None, 0, &mut same), Err(Refusal::Full));
    }
}
