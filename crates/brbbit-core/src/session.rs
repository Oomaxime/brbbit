//! A game as someone plays it: who sits where, which side opens, and what
//! happens when it ends.
//!
//! [`crate::game`] knows the rules of a game. This module knows how a game is
//! played in a host: against the built-in opponent or between two people,
//! the first move changing hands from one game to the next, the bot answering
//! after a pause, a finished game giving way to a new one, the score kept.
//! None of that depends on which host it is, so it lives here and every
//! adapter gets it for nothing.
//!
//! Like the rest of the engine, it keeps nothing. A host stores the [`Match`]
//! and the [`Profile`] it is handed and passes them back, without looking
//! inside. What the engine cannot do itself, which is to wait and to be
//! called again, it asks of the host as [`Effect`]s.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::game::{Board, DynGame, Level, Player, Setup, Status, View};
use crate::games;

/// The seat a person takes against the bot.
const PERSON: Player = 0;
/// Long enough to see your own move land before the bot answers.
const BOT_PAUSE_MS: u32 = 450;
/// How long a finished board stays up before the next game replaces it.
const NEXT_PAUSE_MS: u32 = 2200;

/// Who a person plays against.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// The built-in opponent.
    Bot,
    /// Another person, on the same keyboard.
    Local,
}

impl Mode {
    const ALL: [Mode; 2] = [Mode::Bot, Mode::Local];

    fn id(self) -> &'static str {
        match self {
            Mode::Bot => "bot",
            Mode::Local => "local",
        }
    }

    fn word(self) -> &'static str {
        match self {
            Mode::Bot => "bot",
            Mode::Local => "2 players",
        }
    }
}

/// A game in progress, as a host stores it between requests.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Match {
    /// Which game, by its id.
    pub game: String,
    /// The game's own state.
    pub state: Value,
    pub mode: Mode,
    pub level: Level,
    /// The seat that moved first, so that the next game starts with another.
    pub first: Player,
    /// Goes up with every change. A host that worked something out from an
    /// older revision, such as a bot move it was waiting to ask for, drops it.
    pub revision: u32,
}

/// What a person keeps from one session to the next: how they like to play,
/// and their score against the bot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Profile {
    pub mode: Mode,
    pub level: Level,
    pub wins: u32,
    pub losses: u32,
}

impl Default for Profile {
    fn default() -> Self {
        Profile {
            mode: Mode::Bot,
            level: Level::Medium,
            wins: 0,
            losses: 0,
        }
    }
}

impl Profile {
    /// What a host stored. Where it stored nothing, or something an older
    /// version wrote that no longer reads, the person starts afresh.
    pub fn read(stored: Option<Value>) -> Profile {
        stored
            .and_then(|stored| serde_json::from_value(stored).ok())
            .unwrap_or_default()
    }
}

/// What a host draws for a match: the board, the settings as words to press,
/// and a line to show where the board does not already say it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchView {
    /// A cell carries an action only while a person may play it.
    pub board: Board,
    pub settings: Vec<Setting>,
    pub message: Option<Message>,
    pub is_over: bool,
}

/// One thing a person can set, and the options to choose from.
#[derive(Debug, Clone, Serialize)]
pub struct Setting {
    pub id: &'static str,
    pub options: Vec<Choice>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub id: &'static str,
    /// What a host shows for it.
    pub word: &'static str,
    pub is_chosen: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub text: String,
    /// A result, to draw strong; otherwise a quiet note such as whose move it is.
    pub is_strong: bool,
}

/// Something only a host can do for a match: wait, then ask again. A host
/// drops one whose match has moved on (see [`Match::revision`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Effect {
    /// Ask for the bot's move ([`bot`]) after this pause.
    #[serde(rename_all = "camelCase")]
    Bot { after_ms: u32 },
    /// Open the next game ([`open`], with this match as the last) after this
    /// pause.
    #[serde(rename_all = "camelCase")]
    Next { after_ms: u32 },
}

/// What every request about a match answers: the match and the profile to
/// store, the view to draw, and what to arrange next.
#[derive(Debug, Clone, Serialize)]
pub struct Step {
    #[serde(rename = "match")]
    pub current: Match,
    pub view: MatchView,
    pub profile: Profile,
    /// What the host must newly arrange. Empty where nothing changed.
    pub effects: Vec<Effect>,
}

/// A new game, in the mode and at the level of `profile`. After `last`, the
/// first move goes to the next seat; with no `last`, to the person. `game`
/// names which game to play, else the last one played, else the first there is.
pub fn open(
    last: Option<&Match>,
    profile: Profile,
    game: Option<&str>,
    seed: u64,
) -> Result<Step, String> {
    let id = game
        .or(last.map(|last| last.game.as_str()))
        .unwrap_or(games::ALL[0].info().id);
    let rules = rules_of(id)?;
    let first = last.map_or(PERSON, |last| (last.first + 1) % rules.info().players);
    let (state, view) = rules.new_game(Setup { first }, seed)?;
    let current = Match {
        game: id.to_owned(),
        state,
        mode: profile.mode,
        level: profile.level,
        first,
        revision: last.map_or(0, |last| last.revision.wrapping_add(1)),
    };

    Ok(step(current, view, profile))
}

/// A person's move: `action` is the one found on the cell they pressed.
pub fn press(current: Match, action: Value, profile: Profile) -> Result<Step, String> {
    let before = rules_of(&current.game)?.view(&current.state)?;
    if !is_persons_move(&current, &before.status) {
        return Err("it is not your move".into());
    }

    play(current, action, profile)
}

/// The bot's move, when it is the bot's to make.
pub fn bot(current: Match, profile: Profile, seed: u64) -> Result<Step, String> {
    let rules = rules_of(&current.game)?;
    let before = rules.view(&current.state)?;
    if !is_bots_move(&current, &before.status) {
        return Err("it is not the bot's move".into());
    }
    let action = rules
        .bot(current.state.clone(), current.level, seed)?
        .ok_or("the bot has no move to make")?;

    play(current, action, profile)
}

/// Sets `setting` to `option`, both as [`MatchView::settings`] names them.
/// A new level applies to the game in progress; a new mode starts a new game.
/// Choosing what is already chosen changes nothing.
pub fn choose(
    mut current: Match,
    setting: &str,
    option: &str,
    mut profile: Profile,
    seed: u64,
) -> Result<Step, String> {
    let refuse = || format!("{setting} has no option {option:?}");

    match setting {
        "mode" => {
            let mode = Mode::ALL
                .into_iter()
                .find(|mode| mode.id() == option)
                .ok_or_else(refuse)?;
            if mode == current.mode {
                return unchanged(current, profile);
            }
            profile.mode = mode;
            open(Some(&current), profile, None, seed)
        }
        "level" => {
            let level = Level::ALL
                .into_iter()
                .find(|level| level.word() == option)
                .ok_or_else(refuse)?;
            if level == current.level {
                return unchanged(current, profile);
            }
            profile.level = level;
            current.level = level;
            current.revision = current.revision.wrapping_add(1);
            let view = rules_of(&current.game)?.view(&current.state)?;
            Ok(step(current, view, profile))
        }
        _ => Err(format!("there is no setting {setting:?}")),
    }
}

fn rules_of(id: &str) -> Result<&'static dyn DynGame, String> {
    games::find(id).ok_or_else(|| format!("no game named {id:?}"))
}

fn is_bots_move(current: &Match, status: &Status) -> bool {
    current.mode == Mode::Bot && matches!(status, Status::Playing { to_move } if *to_move != PERSON)
}

fn is_persons_move(current: &Match, status: &Status) -> bool {
    matches!(status, Status::Playing { .. }) && !is_bots_move(current, status)
}

/// Plays `action` for whoever is to move, and keeps the score.
fn play(mut current: Match, action: Value, mut profile: Profile) -> Result<Step, String> {
    let (state, view) = rules_of(&current.game)?.act(current.state, action)?;
    current.state = state;
    current.revision = current.revision.wrapping_add(1);

    if current.mode == Mode::Bot {
        match view.status {
            Status::Won { winner } if winner == PERSON => profile.wins += 1,
            Status::Won { .. } => profile.losses += 1,
            _ => {}
        }
    }

    Ok(step(current, view, profile))
}

fn step(current: Match, view: View, profile: Profile) -> Step {
    let effects = match view.status {
        Status::Playing { .. } if is_bots_move(&current, &view.status) => vec![Effect::Bot {
            after_ms: BOT_PAUSE_MS,
        }],
        Status::Playing { .. } => vec![],
        Status::Won { .. } | Status::Draw => vec![Effect::Next {
            after_ms: NEXT_PAUSE_MS,
        }],
    };

    Step {
        view: describe(&current, view),
        current,
        profile,
        effects,
    }
}

/// The same match again: what the host has already arranged for it stands.
fn unchanged(current: Match, profile: Profile) -> Result<Step, String> {
    let view = rules_of(&current.game)?.view(&current.state)?;

    Ok(Step {
        view: describe(&current, view),
        current,
        profile,
        effects: vec![],
    })
}

fn describe(current: &Match, view: View) -> MatchView {
    let is_over = !matches!(view.status, Status::Playing { .. });
    let mut board = view.board;
    // Nothing is pressable while the bot is to move, or once the game is over.
    if !is_persons_move(current, &view.status) {
        for cell in &mut board.cells {
            cell.action = None;
            cell.ghost = None;
        }
    }

    // Words only where the board does not say it: who won, and whose move it
    // is when two people share the keyboard.
    let message = match (current.mode, view.status) {
        (Mode::Bot, Status::Playing { .. }) => None,
        (Mode::Bot, Status::Won { winner }) => Some(Message {
            text: if winner == PERSON {
                "You win"
            } else {
                "You lose"
            }
            .into(),
            is_strong: true,
        }),
        (_, status) => Some(Message {
            text: view.caption,
            is_strong: !matches!(status, Status::Playing { .. }),
        }),
    };

    let mut settings = vec![Setting {
        id: "mode",
        options: Mode::ALL
            .into_iter()
            .map(|mode| Choice {
                id: mode.id(),
                word: mode.word(),
                is_chosen: mode == current.mode,
            })
            .collect(),
    }];
    // A level means something only against the bot.
    if current.mode == Mode::Bot {
        settings.push(Setting {
            id: "level",
            options: Level::ALL
                .into_iter()
                .map(|level| Choice {
                    id: level.word(),
                    word: level.word(),
                    is_chosen: level == current.level,
                })
                .collect(),
        });
    }

    MatchView {
        board,
        settings,
        message,
        is_over,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fresh() -> Step {
        open(None, Profile::default(), None, 1).unwrap()
    }

    fn cell(index: u8) -> Value {
        json!({ "cell": index })
    }

    fn glyphs(step: &Step) -> String {
        step.view
            .board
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

    /// Plays `cells` in turn, each for whoever is to move, with no bot between.
    fn local_game(cells: &[u8]) -> Step {
        let profile = Profile {
            mode: Mode::Local,
            ..Profile::default()
        };
        let mut step = open(None, profile, None, 1).unwrap();
        for &index in cells {
            step = press(step.current, cell(index), step.profile).unwrap();
        }
        step
    }

    #[test]
    fn the_first_game_is_the_persons_to_open() {
        let step = fresh();
        assert_eq!(step.current.first, PERSON);
        assert_eq!(step.effects, []);
        assert!(step
            .view
            .board
            .cells
            .iter()
            .all(|cell| cell.action.is_some()));
        assert_eq!(step.view.message, None);
    }

    #[test]
    fn after_a_persons_move_the_bot_is_asked_for_after_a_pause() {
        let step = fresh();
        let step = press(step.current, cell(4), step.profile).unwrap();
        assert_eq!(glyphs(&step), "....X....");
        assert_eq!(
            step.effects,
            [Effect::Bot {
                after_ms: BOT_PAUSE_MS
            }]
        );
        // Nothing is pressable while the bot is to move.
        assert!(step
            .view
            .board
            .cells
            .iter()
            .all(|cell| cell.action.is_none()));
        assert!(step
            .view
            .board
            .cells
            .iter()
            .all(|cell| cell.ghost.is_none()));
        // And pressing anyway is refused.
        assert!(press(step.current.clone(), cell(0), step.profile).is_err());

        let step = bot(step.current, step.profile, 7).unwrap();
        assert_eq!(glyphs(&step).matches('O').count(), 1);
        assert_eq!(step.effects, []);
        // It is the person's move again: the bot has none to make.
        assert!(bot(step.current, step.profile, 7).is_err());
    }

    #[test]
    fn every_change_raises_the_revision() {
        let first = fresh();
        let second = press(first.current.clone(), cell(4), first.profile).unwrap();
        let third = bot(second.current.clone(), second.profile, 3).unwrap();
        let fourth = choose(third.current.clone(), "level", "hard", third.profile, 0).unwrap();
        let revisions = [&first, &second, &third, &fourth].map(|step| step.current.revision);
        assert_eq!(revisions, [0, 1, 2, 3]);
    }

    #[test]
    fn the_first_move_changes_hands_with_every_game() {
        let one = fresh();
        let two = open(Some(&one.current), one.profile, None, 2).unwrap();
        let three = open(Some(&two.current), two.profile, None, 3).unwrap();
        assert_eq!(
            [one.current.first, two.current.first, three.current.first],
            [0, 1, 0]
        );
        // When the first move is the bot's, the host is told to ask for it.
        assert_eq!(
            two.effects,
            [Effect::Bot {
                after_ms: BOT_PAUSE_MS
            }]
        );
        assert!(two.current.revision > one.current.revision);
    }

    #[test]
    fn a_finished_game_asks_for_the_next_and_two_players_keep_no_score() {
        // X takes the top row while O plays below.
        let step = local_game(&[0, 3, 1, 4, 2]);
        assert!(step.view.is_over);
        assert_eq!(
            step.effects,
            [Effect::Next {
                after_ms: NEXT_PAUSE_MS
            }]
        );
        assert_eq!(
            step.view.message,
            Some(Message {
                text: "X wins".into(),
                is_strong: true
            })
        );
        assert!(step
            .view
            .board
            .cells
            .iter()
            .all(|cell| cell.action.is_none()));
        assert_eq!((step.profile.wins, step.profile.losses), (0, 0));
        // Between two people the quiet note says whose move it is.
        assert_eq!(
            local_game(&[0]).view.message,
            Some(Message {
                text: "O to move".into(),
                is_strong: false
            })
        );
    }

    #[test]
    fn a_game_against_the_bot_is_scored_once() {
        // Hard against easy until someone wins, the person playing hard's
        // moves: whoever wins, exactly one result is recorded.
        let mut step = fresh();
        for seed in 0..200 {
            if step.view.is_over {
                break;
            }
            step = if step.effects.is_empty() {
                let rules = rules_of(&step.current.game).unwrap();
                let action = rules
                    .bot(step.current.state.clone(), Level::Hard, seed)
                    .unwrap()
                    .unwrap();
                press(step.current, action, step.profile).unwrap()
            } else {
                let easy = Match {
                    level: Level::Easy,
                    ..step.current
                };
                bot(easy, step.profile, seed).unwrap()
            };
        }
        assert!(step.view.is_over);
        assert_eq!(step.profile.wins + step.profile.losses, 1);
        let won = step.profile.wins == 1;
        assert_eq!(
            step.view.message.unwrap().text,
            if won { "You win" } else { "You lose" }
        );
    }

    #[test]
    fn a_new_level_keeps_the_game_and_a_new_mode_starts_one() {
        let step = fresh();
        let step = press(step.current, cell(4), step.profile).unwrap();

        let harder = choose(step.current.clone(), "level", "hard", step.profile, 0).unwrap();
        assert_eq!(glyphs(&harder), "....X....");
        assert_eq!(
            (harder.current.level, harder.profile.level),
            (Level::Hard, Level::Hard)
        );
        // The bot is still to move: the host is asked again, for the new revision.
        assert_eq!(
            harder.effects,
            [Effect::Bot {
                after_ms: BOT_PAUSE_MS
            }]
        );

        let local = choose(harder.current.clone(), "mode", "local", harder.profile, 0).unwrap();
        assert_eq!(glyphs(&local), ".........");
        assert_eq!(local.profile.mode, Mode::Local);
        // A new game: the first move has changed hands, and no bot is asked for.
        assert_eq!(local.current.first, 1);
        assert_eq!(local.effects, []);
        // Two people need no level.
        let ids: Vec<_> = local
            .view
            .settings
            .iter()
            .map(|setting| setting.id)
            .collect();
        assert_eq!(ids, ["mode"]);
    }

    #[test]
    fn choosing_what_is_chosen_changes_nothing() {
        let step = fresh();
        let step = press(step.current, cell(4), step.profile).unwrap();
        for (setting, option) in [("mode", "bot"), ("level", "medium")] {
            let same = choose(step.current.clone(), setting, option, step.profile, 0).unwrap();
            assert_eq!(same.current, step.current);
            // The bot move the host is already waiting to ask for still stands.
            assert_eq!(same.effects, []);
        }
        assert!(choose(step.current.clone(), "level", "impossible", step.profile, 0).is_err());
        assert!(choose(step.current, "volume", "loud", step.profile, 0).is_err());
    }

    #[test]
    fn the_settings_say_what_is_chosen() {
        let step = fresh();
        let chosen: Vec<_> = step
            .view
            .settings
            .iter()
            .flat_map(|setting| &setting.options)
            .filter(|option| option.is_chosen)
            .map(|option| option.word)
            .collect();
        assert_eq!(chosen, ["bot", "medium"]);
    }

    #[test]
    fn a_profile_that_no_longer_reads_starts_afresh() {
        assert_eq!(Profile::read(None), Profile::default());
        assert_eq!(Profile::read(Some(json!("gibberish"))), Profile::default());
        // A field an older version did not write takes its default.
        let partial = Profile::read(Some(json!({ "level": "hard", "wins": 3 })));
        assert_eq!(
            (partial.level, partial.wins, partial.mode),
            (Level::Hard, 3, Mode::Bot)
        );
    }
}
