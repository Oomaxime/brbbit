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

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::game::{Board, DynGame, Level, Player, Setup, Status, View};
use crate::games;

/// The seat a person takes against the bot.
const PERSON: Player = 0;
/// Long enough to see your own move land before the bot answers.
const BOT_PAUSE_MS: u32 = 450;
/// How long a finished board stays up before the next game replaces it.
pub(crate) const NEXT_PAUSE_MS: u32 = 2200;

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
    /// The modes of a match a person may choose between.
    ///
    /// Two people on one keyboard is played right, and is not among them:
    /// BRBbit is for one person, while their agent works. Someone else to
    /// play against is found far away, and that is offered beside these
    /// ([`ONLINE`]).
    const OFFERED: &'static [Mode] = &[Mode::Bot];

    /// The mode a person who asked for `self` plays in: what they asked for
    /// where it is offered, as a profile may hold a mode that no longer is.
    fn offered(self) -> Mode {
        if Mode::OFFERED.contains(&self) {
            self
        } else {
            Mode::OFFERED[0]
        }
    }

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

/// The option of the mode that plays against someone else, far away.
///
/// It is offered among the modes and is not one of a [`Match`]: such a game
/// is kept by a server, in a room ([`crate::room`]), and reaching a server is
/// a host's to do. A host that can do it does when this is pressed, and
/// never hands the choice to the engine; one that cannot is not shown it
/// ([`offline`]).
pub const ONLINE: &str = "online";

/// The modes as a board offers them. `chosen` is the mode of the match on
/// the board; in a room there is none, and `is_online` says so instead.
pub(crate) fn modes(chosen: Option<Mode>, is_online: bool) -> Setting {
    let mut options: Vec<Choice> = Mode::OFFERED
        .iter()
        .copied()
        .map(|mode| Choice {
            id: mode.id(),
            word: mode.word(),
            is_chosen: chosen == Some(mode),
        })
        .collect();
    options.push(Choice {
        id: ONLINE,
        word: ONLINE,
        is_chosen: is_online,
    });

    Setting {
        id: "mode",
        options,
    }
}

/// Takes out of `view` what only a host that reaches a game server can
/// offer. A choice of one is no choice, so the mode then goes altogether.
pub fn offline(view: &mut MatchView) {
    for setting in &mut view.settings {
        if setting.id == "mode" {
            setting.options.retain(|option| option.id != ONLINE);
        }
    }
    view.settings
        .retain(|setting| setting.id != "mode" || setting.options.len() > 1);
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
/// what they last chose to play, and their score against the bot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Profile {
    pub mode: Mode,
    pub level: Level,
    /// The game they last chose, by its id: the one their next session opens.
    /// Nothing for someone who never chose.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game: Option<String>,
    /// The score against the bot in each game played, by the game's id.
    pub scores: BTreeMap<String, Score>,
}

/// Games against the bot, counted by how they ended for the person.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Score {
    pub wins: u32,
    pub losses: u32,
    pub draws: u32,
}

impl Default for Profile {
    fn default() -> Self {
        Profile {
            mode: Mode::Bot,
            level: Level::Medium,
            game: None,
            scores: BTreeMap::new(),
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
    /// Which game the board is of, by its id. A host that finds a person an
    /// opponent far away asks for one at this game.
    pub game: String,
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

/// Something only a host can do for a match: wait. When the pause is over the
/// host hands the effect back ([`wake`]), unless the match has moved on since
/// (see [`Match::revision`]). A host need not know one kind from another.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Effect {
    /// The bot is to move, after this pause.
    #[serde(rename_all = "camelCase")]
    Bot { after_ms: u32 },
    /// The game is over: the next one opens after this pause.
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
    /// Everything this match is waiting for. It depends on the match alone, so
    /// a host arranges it once for each revision, and can arrange it again
    /// from what it stored after losing its timers.
    pub effects: Vec<Effect>,
}

/// A new game, in the mode and at the level of `profile`.
///
/// `game` names which game to play. Without it, it is the game of `last`,
/// the match this one follows; with no `last`, the game the person last
/// chose; and failing that, or where the engine no longer has the game, the
/// first there is.
///
/// After a match of the same game the first move goes to the next seat. The
/// first game of a game is the person's to open.
pub fn open(
    last: Option<&Match>,
    mut profile: Profile,
    game: Option<&str>,
    seed: u64,
) -> Result<Step, String> {
    let is_known = |id: &&str| games::find(id).is_some();
    let played = last.map(|last| last.game.as_str()).filter(is_known);
    let chosen = profile.game.as_deref().filter(is_known);
    let id = game
        .or(played)
        .or(chosen)
        .unwrap_or(games::ALL[0].info().id)
        .to_owned();
    let rules = rules_of(&id)?;
    let info = rules.info();
    let first = match last {
        Some(last) if last.game == id => (last.first % info.players + 1) % info.players,
        _ => PERSON,
    };
    let (state, view) = rules.new_game(Setup { first }, seed)?;
    // A game asked for by name is a game chosen.
    if game.is_some() {
        profile.game = Some(id.clone());
    }
    let current = Match {
        game: id,
        state,
        // A game with no bot is played between people, whatever the profile says.
        mode: if info.has_bot {
            profile.mode.offered()
        } else {
            Mode::Local
        },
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

/// What follows a pause the host was asked for: `effect` is the one it was
/// handed, and waited for.
pub fn wake(current: Match, effect: Effect, profile: Profile, seed: u64) -> Result<Step, String> {
    match effect {
        Effect::Bot { .. } => bot(current, profile, seed),
        Effect::Next { .. } => open(Some(&current), profile, None, seed),
    }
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
/// A new level applies to the game in progress; a new mode starts a new game,
/// and so does another game. Choosing what is already chosen changes nothing:
/// the match keeps its revision.
pub fn choose(
    mut current: Match,
    setting: &str,
    option: &str,
    mut profile: Profile,
    seed: u64,
) -> Result<Step, String> {
    let refuse = || format!("{setting} has no option {option:?}");

    match setting {
        "mode" if option == ONLINE => {
            Err("a game against someone far away is the host's to arrange".into())
        }
        "mode" => {
            let mode = Mode::OFFERED
                .iter()
                .copied()
                .find(|mode| mode.id() == option)
                .ok_or_else(refuse)?;
            let rules = rules_of(&current.game)?;
            if !rules.info().has_bot {
                return Err(format!("{} has no bot to play against", rules.info().title));
            }
            if mode == current.mode {
                return unchanged(current, profile);
            }
            profile.mode = mode;
            open(Some(&current), profile, None, seed)
        }
        "game" => {
            let id = games::find(option).ok_or_else(refuse)?.info().id;
            if id == current.game {
                return unchanged(current, profile);
            }
            open(Some(&current), profile, Some(id), seed)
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
        let score = profile.scores.entry(current.game.clone()).or_default();
        let ended = match view.status {
            Status::Playing { .. } => None,
            Status::Won { winner } if winner == PERSON => Some(&mut score.wins),
            Status::Won { .. } => Some(&mut score.losses),
            Status::Draw => Some(&mut score.draws),
        };
        if let Some(count) = ended {
            *count = count.saturating_add(1);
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

/// The same match again, at the same revision.
fn unchanged(current: Match, profile: Profile) -> Result<Step, String> {
    let view = rules_of(&current.game)?.view(&current.state)?;

    Ok(step(current, view, profile))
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

    // A game with no bot has no mode to choose, and a level means something
    // only against the bot.
    let has_bot = games::find(&current.game).is_some_and(|rules| rules.info().has_bot);
    let mut settings = Vec::new();
    if has_bot {
        settings.push(modes(Some(current.mode), false));
    }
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

    // Last, so that the lines above it stand where they stood when there was
    // one game, and where they stand in a room, which has no such line.
    settings.extend(games(&current.game));

    MatchView {
        game: current.game.clone(),
        board,
        settings,
        message,
        is_over,
    }
}

/// The games as a board offers them, where there is more than one: a choice
/// of one is no choice. `chosen` is the id of the game on the board.
fn games(chosen: &str) -> Option<Setting> {
    let options: Vec<Choice> = games::ALL
        .iter()
        .map(|game| game.info())
        .map(|info| Choice {
            id: info.id,
            word: info.word,
            is_chosen: info.id == chosen,
        })
        .collect();

    (options.len() > 1).then_some(Setting {
        id: "game",
        options,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const BOT_DUE: Effect = Effect::Bot {
        after_ms: BOT_PAUSE_MS,
    };
    const NEXT_DUE: Effect = Effect::Next {
        after_ms: NEXT_PAUSE_MS,
    };

    fn fresh() -> Step {
        open(None, Profile::default(), None, 1).unwrap()
    }

    fn cell(index: u8) -> Value {
        json!({ "cell": index })
    }

    /// A person's press on the cell of this index.
    fn pressed(step: &Step, index: u8) -> Step {
        press(step.current.clone(), cell(index), step.profile.clone()).unwrap()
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

    /// Plays `cells` in turn, each for whoever is to move, with no bot
    /// between. No request opens such a game while two players is not on
    /// offer, so the match is put in that mode by hand.
    fn local_game(cells: &[u8]) -> Step {
        let mut step = fresh();
        step.current.mode = Mode::Local;
        for &index in cells {
            step = pressed(&step, index);
        }
        step
    }

    fn score(step: &Step) -> Score {
        step.profile
            .scores
            .get(&step.current.game)
            .copied()
            .unwrap_or_default()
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
    fn after_a_persons_move_the_bot_is_woken_after_a_pause() {
        let step = pressed(&fresh(), 4);
        assert_eq!(glyphs(&step), "....X....");
        assert_eq!(step.effects, [BOT_DUE]);
        // Nothing is pressable while the bot is to move.
        assert!(step
            .view
            .board
            .cells
            .iter()
            .all(|cell| cell.action.is_none() && cell.ghost.is_none()));
        // And pressing anyway is refused.
        assert!(press(step.current.clone(), cell(0), step.profile.clone()).is_err());

        // The host hands the effect back when the pause is over.
        let step = wake(step.current, BOT_DUE, step.profile, 7).unwrap();
        assert_eq!(glyphs(&step).matches('O').count(), 1);
        assert_eq!(step.effects, []);
        // It is the person's move again: the bot has none to make.
        assert!(wake(step.current, BOT_DUE, step.profile, 7).is_err());
    }

    #[test]
    fn every_change_raises_the_revision() {
        let first = fresh();
        let second = pressed(&first, 4);
        let third = wake(second.current.clone(), BOT_DUE, second.profile.clone(), 3).unwrap();
        let fourth = choose(
            third.current.clone(),
            "level",
            "hard",
            third.profile.clone(),
            0,
        )
        .unwrap();
        let revisions = [&first, &second, &third, &fourth].map(|step| step.current.revision);
        assert_eq!(revisions, [0, 1, 2, 3]);
    }

    #[test]
    fn the_first_move_changes_hands_with_every_game() {
        let one = fresh();
        let two = open(Some(&one.current), one.profile.clone(), None, 2).unwrap();
        let three = open(Some(&two.current), two.profile.clone(), None, 3).unwrap();
        assert_eq!(
            [one.current.first, two.current.first, three.current.first],
            [0, 1, 0]
        );
        // When the first move is the bot's, the host is told to wake it.
        assert_eq!(two.effects, [BOT_DUE]);
        assert!(two.current.revision > one.current.revision);
    }

    #[test]
    fn a_finished_game_asks_for_the_next_and_two_players_keep_no_score() {
        // X takes the top row while O plays below.
        let step = local_game(&[0, 3, 1, 4, 2]);
        assert!(step.view.is_over);
        assert_eq!(step.effects, [NEXT_DUE]);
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
        assert!(step.profile.scores.is_empty());
        // Between two people the quiet note says whose move it is.
        assert_eq!(
            local_game(&[0]).view.message,
            Some(Message {
                text: "O to move".into(),
                is_strong: false
            })
        );

        // The pause over, the next game opens, the other side moving first.
        let next = wake(step.current, NEXT_DUE, step.profile, 9).unwrap();
        assert_eq!(glyphs(&next), ".........");
        assert_eq!(next.current.first, 1);
    }

    #[test]
    fn two_players_is_kept_and_not_offered() {
        // Among the modes there is the bot, and someone far away: not two
        // people at one keyboard.
        let step = pressed(&fresh(), 4);
        let ids = |step: &Step| -> Vec<_> {
            step.view
                .settings
                .iter()
                .map(|setting| setting.id)
                .collect()
        };
        assert_eq!(ids(&step), ["mode", "level", "game"]);
        let words: Vec<_> = step.view.settings[0]
            .options
            .iter()
            .map(|option| (option.word, option.is_chosen))
            .collect();
        assert_eq!(words, [("bot", true), ("online", false)]);

        // Asking for it by name is refused, as any option the engine has not.
        let asked = choose(
            step.current.clone(),
            "mode",
            "local",
            step.profile.clone(),
            0,
        );
        assert!(asked.is_err());

        // A profile kept from when it was offered opens against the bot, and
        // is handed back as it was kept.
        let kept = Profile {
            mode: Mode::Local,
            ..Profile::default()
        };
        let opened = open(None, kept.clone(), None, 1).unwrap();
        assert_eq!(opened.current.mode, Mode::Bot);
        assert_eq!(ids(&opened), ["mode", "level", "game"]);
        assert_eq!(opened.profile, kept);

        // A game between two people that a host still holds is played to its
        // end with nothing to set, and the next one is against the bot.
        let local = local_game(&[0, 3, 1, 4]);
        assert_eq!(ids(&local), ["mode", "game"]);
        assert!(local.view.settings[0]
            .options
            .iter()
            .all(|option| !option.is_chosen));
        let over = pressed(&local, 2);
        let next = wake(over.current, NEXT_DUE, over.profile, 9).unwrap();
        assert_eq!(next.current.mode, Mode::Bot);
        assert_eq!(next.effects, [BOT_DUE]);
    }

    #[test]
    fn a_game_against_the_bot_is_scored_once_under_its_game() {
        // The person plays hard's moves against an easy bot until someone
        // wins: whoever it is, exactly one result is recorded.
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
                wake(easy, BOT_DUE, step.profile, seed).unwrap()
            };
        }
        assert!(step.view.is_over);
        let score = score(&step);
        assert_eq!(score.wins + score.losses, 1);
        assert_eq!(score.draws, 0);
        assert_eq!(
            step.profile.scores.keys().collect::<Vec<_>>(),
            ["tictactoe"]
        );
        assert_eq!(
            step.view.message.unwrap().text,
            if score.wins == 1 {
                "You win"
            } else {
                "You lose"
            }
        );
    }

    #[test]
    fn a_host_that_cannot_go_online_is_not_offered_it() {
        // Playing online is offered, and is not the engine's to arrange.
        let step = pressed(&fresh(), 4);
        let asked = choose(
            step.current.clone(),
            "mode",
            ONLINE,
            step.profile.clone(),
            0,
        );
        assert!(asked.is_err());

        // Without it there is one mode left, and so none to show.
        let mut view = step.view;
        offline(&mut view);
        let ids: Vec<_> = view.settings.iter().map(|setting| setting.id).collect();
        assert_eq!(ids, ["level", "game"]);
        // Taking it out twice changes nothing more.
        offline(&mut view);
        assert_eq!(view.settings.len(), 2);
    }

    #[test]
    fn a_new_level_keeps_the_game() {
        let step = pressed(&fresh(), 4);

        let harder = choose(
            step.current.clone(),
            "level",
            "hard",
            step.profile.clone(),
            0,
        )
        .unwrap();
        assert_eq!(glyphs(&harder), "....X....");
        assert_eq!(
            (harder.current.level, harder.profile.level),
            (Level::Hard, Level::Hard)
        );
        // The bot is still to move: the new revision is waiting for it too.
        assert_eq!(harder.effects, [BOT_DUE]);
    }

    #[test]
    fn choosing_what_is_chosen_changes_nothing() {
        let step = pressed(&fresh(), 4);
        for (setting, option) in [("mode", "bot"), ("level", "medium")] {
            let same = choose(
                step.current.clone(),
                setting,
                option,
                step.profile.clone(),
                0,
            )
            .unwrap();
            // Same match, same revision, and still waiting for the same thing:
            // a host that stores this answer loses nothing by it.
            assert_eq!(same.current, step.current);
            assert_eq!(same.effects, step.effects);
            assert_eq!(same.effects, [BOT_DUE]);
        }
        let refused = |setting, option| {
            choose(
                step.current.clone(),
                setting,
                option,
                step.profile.clone(),
                0,
            )
            .is_err()
        };
        assert!(refused("level", "impossible"));
        assert!(refused("volume", "loud"));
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
        assert_eq!(chosen, ["bot", "medium", "tic-tac-toe"]);
    }

    /// The words of the setting of this id, and which one is chosen.
    fn offered(step: &Step, id: &str) -> Vec<(&'static str, bool)> {
        let setting = step.view.settings.iter().find(|setting| setting.id == id);
        setting.map_or_else(Vec::new, |setting| {
            setting
                .options
                .iter()
                .map(|option| (option.word, option.is_chosen))
                .collect()
        })
    }

    fn chosen(step: &Step, setting: &str, option: &str) -> Step {
        choose(
            step.current.clone(),
            setting,
            option,
            step.profile.clone(),
            5,
        )
        .unwrap()
    }

    #[test]
    fn a_game_is_chosen_among_the_words_beside_the_board() {
        // Mid-game, with the bot to move: the choice is there all along.
        let step = pressed(&fresh(), 4);
        assert_eq!(
            offered(&step, "game"),
            [("tic-tac-toe", true), ("four in a row", false)]
        );
        assert_eq!(step.view.game, "tictactoe");
        // The game on the board is no choice to keep: nobody made it.
        assert_eq!(step.profile.game, None);

        // Another game is a new game of it, at once, and the person's to open.
        let other = chosen(&step, "game", "fourinarow");
        assert_eq!(other.current.game, "fourinarow");
        assert_eq!(other.view.game, "fourinarow");
        assert_eq!((other.view.board.rows, other.view.board.cols), (6, 7));
        assert_eq!(glyphs(&other), ".".repeat(42));
        assert_eq!(other.current.first, PERSON);
        assert_eq!(other.effects, []);
        assert!(other.current.revision > step.current.revision);
        assert_eq!(
            offered(&other, "game"),
            [("tic-tac-toe", false), ("four in a row", true)]
        );
        // The mode and the level are the person's, whatever the game.
        assert_eq!(offered(&other, "level"), offered(&step, "level"));
        assert_eq!(other.profile.game.as_deref(), Some("fourinarow"));

        // It is played as the first was: a press, then the bot after a pause.
        let dropped = press(
            other.current.clone(),
            json!({ "column": 3 }),
            other.profile.clone(),
        )
        .unwrap();
        let mine = &dropped.view.board.cells[38];
        assert_eq!((mine.glyph.as_str(), mine.tone), ("●", Some(PERSON)));
        // The board stands upright, which is how a host knows to draw a
        // rack and to let the disc fall.
        assert!(dropped.view.board.upright);
        assert_eq!(dropped.effects, [BOT_DUE]);
        let answered = wake(dropped.current, BOT_DUE, dropped.profile, 7).unwrap();
        // The bot's disc is the same disc: its tone says whose it is.
        assert_eq!(glyphs(&answered).matches('●').count(), 2);
        let tones = answered
            .view
            .board
            .cells
            .iter()
            .filter_map(|cell| cell.tone);
        assert_eq!(tones.filter(|tone| *tone != PERSON).count(), 1);

        // Choosing the game on the board changes nothing, and a game the
        // engine does not have is refused.
        let same = chosen(&answered, "game", "fourinarow");
        assert_eq!(same.current, answered.current);
        let asked = choose(
            answered.current.clone(),
            "game",
            "chess",
            answered.profile.clone(),
            0,
        );
        assert!(asked.is_err());
    }

    #[test]
    fn the_game_last_chosen_is_the_one_that_opens() {
        let kept = chosen(&fresh(), "game", "fourinarow").profile;

        // In a session that has played nothing yet.
        let opened = open(None, kept.clone(), None, 1).unwrap();
        assert_eq!(opened.current.game, "fourinarow");
        // After a match, the next one is of the same game, whatever was
        // chosen meanwhile in another session, and the first move changes
        // hands as it does in any game.
        let next = open(Some(&fresh().current), kept.clone(), None, 2).unwrap();
        assert_eq!(next.current.game, "tictactoe");
        assert_eq!(next.current.first, 1);
        let again = open(Some(&opened.current), kept.clone(), None, 3).unwrap();
        assert_eq!(
            (again.current.game.as_str(), again.current.first),
            ("fourinarow", 1)
        );
        // A game asked for by name is a choice like any other.
        let named = open(None, kept.clone(), Some("tictactoe"), 4).unwrap();
        assert_eq!(named.profile.game.as_deref(), Some("tictactoe"));

        // A choice of a game that is gone opens the first game, and what an
        // older version kept, with no choice in it, does too.
        let gone = Profile {
            game: Some("chess".into()),
            ..Profile::default()
        };
        assert_eq!(open(None, gone, None, 1).unwrap().current.game, "tictactoe");
        let older = Profile::read(Some(json!({ "mode": "bot", "level": "hard" })));
        assert_eq!(older.game, None);
        // Nobody who never chose has a choice written down for them.
        let written = serde_json::to_value(fresh().profile).unwrap();
        assert!(written.get("game").is_none());
    }

    #[test]
    fn a_draw_against_the_bot_is_said_and_scored() {
        // A board of four in a row with one place left, top right, and no
        // line to make there: the person drops the last disc.
        let pairs = |first: u8| -> Vec<u8> { (0..6).map(|level| (first + level) % 2).collect() };
        let mut columns: Vec<Vec<u8>> = [0, 0, 1, 1, 0, 0, 1].map(pairs).into();
        assert_eq!(columns[6].pop(), Some(0));
        let step = Step {
            current: Match {
                game: "fourinarow".into(),
                state: json!({ "columns": columns, "toMove": 0, "winner": null }),
                ..fresh().current
            },
            ..fresh()
        };

        let over = press(step.current, json!({ "column": 6 }), step.profile).unwrap();
        assert!(over.view.is_over);
        assert_eq!(
            over.view.message,
            Some(Message {
                text: "Draw".into(),
                is_strong: true
            })
        );
        assert_eq!(
            score(&over),
            Score {
                wins: 0,
                losses: 0,
                draws: 1
            }
        );
        // And the next game follows, as after any other.
        assert_eq!(over.effects, [NEXT_DUE]);
    }

    #[test]
    fn a_last_match_from_a_game_that_is_gone_starts_the_first_game() {
        let gone = Match {
            game: "chess".into(),
            ..fresh().current
        };
        let step = open(Some(&gone), Profile::default(), None, 1).unwrap();
        assert_eq!(step.current.game, "tictactoe");
        // Asking for a game by a name the engine does not know is refused.
        assert!(open(None, Profile::default(), Some("chess"), 1).is_err());
    }

    #[test]
    fn numbers_at_their_ceiling_do_not_overflow() {
        // A host hands back what it stored, and nothing says it is sound.
        let last = Match {
            first: Player::MAX,
            revision: u32::MAX,
            ..fresh().current
        };
        let step = open(Some(&last), Profile::default(), None, 1).unwrap();
        assert!(step.current.first < 2);
        assert_eq!(step.current.revision, 0);

        // A score that cannot go higher stays where it is.
        let full = Score {
            wins: u32::MAX,
            losses: u32::MAX,
            draws: u32::MAX,
        };
        let mut step = fresh();
        step.profile.scores.insert("tictactoe".into(), full);
        for seed in 0..200 {
            if step.view.is_over {
                break;
            }
            let rules = rules_of(&step.current.game).unwrap();
            step = if step.effects.is_empty() {
                let action = rules
                    .bot(step.current.state.clone(), Level::Hard, seed)
                    .unwrap()
                    .unwrap();
                press(step.current, action, step.profile).unwrap()
            } else {
                wake(step.current, BOT_DUE, step.profile, seed).unwrap()
            };
        }
        assert!(step.view.is_over);
        assert_eq!(score(&step), full);
    }

    #[test]
    fn a_profile_that_no_longer_reads_starts_afresh() {
        assert_eq!(Profile::read(None), Profile::default());
        assert_eq!(Profile::read(Some(json!("gibberish"))), Profile::default());
        // A field an older version did not write takes its default.
        let partial = Profile::read(Some(json!({
            "level": "hard",
            "scores": { "tictactoe": { "wins": 3 } },
        })));
        assert_eq!((partial.level, partial.mode), (Level::Hard, Mode::Bot));
        assert_eq!(
            partial.scores["tictactoe"],
            Score {
                wins: 3,
                losses: 0,
                draws: 0
            }
        );
    }
}
