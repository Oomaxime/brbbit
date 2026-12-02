//! The one door into the engine: a JSON request in, a JSON reply out.
//!
//! A host opens a match, then sends back what happens to it: a cell pressed,
//! a setting chosen, the bot's turn come. Every such request answers the
//! match and the profile to store, the view to draw and what to arrange next
//! (see [`crate::session`]).
//!
//! Every reply is an object with `ok`. A refused request (an illegal move, a
//! state the rules could not have produced, an unknown game) answers
//! `{"ok":false,"error":"..."}` and never panics, so a host can pass on what
//! a player or a peer sent without checking it first.

use serde::Deserialize;
use serde_json::{json, Value};

use crate::games;
use crate::session::{self, Match, Profile, Step};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    /// The games on offer.
    Games,
    /// A new game. `last` is the match it follows, if any, and `profile` what
    /// the host stored for the person; either may be missing, or left over
    /// from an older version, and the person then starts afresh. `game` names
    /// which game, where there is a choice to make.
    Open {
        #[serde(default)]
        last: Option<Value>,
        #[serde(default)]
        profile: Option<Value>,
        #[serde(default)]
        game: Option<String>,
        #[serde(default)]
        seed: u64,
    },
    /// A person pressed a cell: `action` is the one the view put on it.
    Press {
        #[serde(rename = "match")]
        current: Match,
        action: Value,
        #[serde(default)]
        profile: Option<Value>,
    },
    /// The pause before the bot's move is over.
    Bot {
        #[serde(rename = "match")]
        current: Match,
        #[serde(default)]
        profile: Option<Value>,
        #[serde(default)]
        seed: u64,
    },
    /// A person chose an option of a setting, both named as the view names them.
    Choose {
        #[serde(rename = "match")]
        current: Match,
        setting: String,
        option: String,
        #[serde(default)]
        profile: Option<Value>,
        #[serde(default)]
        seed: u64,
    },
}

pub fn handle(request: &str) -> String {
    let reply = match answer(request) {
        Ok(reply) => reply,
        Err(error) => json!({ "ok": false, "error": error }),
    };
    reply.to_string()
}

fn answer(request: &str) -> Result<Value, String> {
    let request: Request =
        serde_json::from_str(request).map_err(|error| format!("unreadable request: {error}"))?;

    let step = match request {
        Request::Games => {
            let list: Vec<_> = games::ALL.iter().map(|game| game.info()).collect();
            return Ok(json!({ "ok": true, "games": list }));
        }
        Request::Open {
            last,
            profile,
            game,
            seed,
        } => {
            let last: Option<Match> = last.and_then(|last| serde_json::from_value(last).ok());
            session::open(last.as_ref(), Profile::read(profile), game.as_deref(), seed)
        }
        Request::Press {
            current,
            action,
            profile,
        } => session::press(current, action, Profile::read(profile)),
        Request::Bot {
            current,
            profile,
            seed,
        } => session::bot(current, Profile::read(profile), seed),
        Request::Choose {
            current,
            setting,
            option,
            profile,
            seed,
        } => session::choose(current, &setting, &option, Profile::read(profile), seed),
    }?;

    told(step)
}

fn told(step: Step) -> Result<Value, String> {
    let mut reply = serde_json::to_value(step).map_err(|error| error.to_string())?;
    reply["ok"] = Value::Bool(true);
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(request: Value) -> Value {
        serde_json::from_str(&handle(&request.to_string())).unwrap()
    }

    #[test]
    fn lists_the_games() {
        let reply = ask(json!({ "op": "games" }));
        assert_eq!(reply["games"][0]["id"], "tictactoe");
    }

    #[test]
    fn a_host_plays_a_game_by_passing_back_what_it_was_handed() {
        let opened = ask(json!({ "op": "open", "seed": 7 }));
        assert_eq!(opened["ok"], true);
        assert_eq!(
            opened["view"]["board"]["cells"].as_array().unwrap().len(),
            9
        );
        assert_eq!(opened["view"]["isOver"], false);
        assert_eq!(opened["effects"], json!([]));

        // A host sends back the action it found on the cell it drew.
        let action = opened["view"]["board"]["cells"][4]["action"].clone();
        let pressed = ask(json!({
            "op": "press", "match": opened["match"], "action": action, "profile": opened["profile"],
        }));
        assert_eq!(pressed["view"]["board"]["cells"][4]["glyph"], "X");
        assert_eq!(
            pressed["effects"],
            json!([{ "kind": "bot", "afterMs": 450 }])
        );

        let answered = ask(json!({
            "op": "bot", "match": pressed["match"], "profile": pressed["profile"], "seed": 1,
        }));
        assert_eq!(answered["ok"], true);
        assert_eq!(answered["match"]["revision"], 2);

        let harder = ask(json!({
            "op": "choose", "match": answered["match"], "setting": "level", "option": "hard",
            "profile": answered["profile"],
        }));
        assert_eq!(harder["profile"]["level"], "hard");
        assert_eq!(
            harder["view"]["settings"][1]["options"][2],
            json!({ "id": "hard", "word": "hard", "isChosen": true })
        );

        // The next game follows this one: the bot opens it.
        let next =
            ask(json!({ "op": "open", "last": harder["match"], "profile": harder["profile"] }));
        assert_eq!(next["match"]["first"], 1);
        assert_eq!(next["profile"]["level"], "hard");
    }

    #[test]
    fn what_an_older_version_stored_starts_afresh() {
        let opened = ask(json!({
            "op": "open", "last": { "id": 12, "view": {} }, "profile": { "wins": "many" },
        }));
        assert_eq!(opened["ok"], true);
        assert_eq!(opened["match"]["first"], 0);
        assert_eq!(
            opened["profile"],
            json!({ "mode": "bot", "level": "medium", "wins": 0, "losses": 0 })
        );
    }

    #[test]
    fn refuses_bad_input_without_panicking() {
        let opened = ask(json!({ "op": "open" }));
        let broken = |state: Value| {
            let mut current = opened["match"].clone();
            current["state"] = state;
            current
        };

        for request in [
            "not json".to_string(),
            json!({ "op": "open", "game": "chess" }).to_string(),
            json!({ "op": "press", "match": {}, "action": {} }).to_string(),
            // A cell that is not on the board.
            json!({ "op": "press", "match": opened["match"], "action": { "cell": 9 } }).to_string(),
            // It is the person's move, not the bot's.
            json!({ "op": "bot", "match": opened["match"] }).to_string(),
            // Two marks on one cell: no game reaches this.
            json!({
                "op": "press", "action": { "cell": 1 },
                "match": broken(json!({ "marks": [[0], [0]], "toMove": 0, "turn": 2, "winner": null })),
            })
            .to_string(),
            // A cell off the board.
            json!({
                "op": "press", "action": { "cell": 1 },
                "match": broken(json!({ "marks": [[42], []], "toMove": 0, "turn": 1, "winner": null })),
            })
            .to_string(),
            json!({ "op": "choose", "match": opened["match"], "setting": "level", "option": "godlike" })
                .to_string(),
        ] {
            let reply: Value = serde_json::from_str(&handle(&request)).unwrap();
            assert_eq!(reply["ok"], false, "{request}");
            assert!(reply["error"].is_string());
        }
    }
}
