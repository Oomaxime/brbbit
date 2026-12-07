//! The one door into the engine: a JSON request in, a JSON reply out.
//!
//! A host opens a match, then sends back what happens to it: a cell pressed,
//! a setting chosen, a pause it was asked for now over. Every such request
//! answers the match and the profile to store, the view to draw and what to
//! wait for next (see [`crate::session`]).
//!
//! A game played against someone far apart is kept by a server, not by the
//! host: the host hands over what the server told it and gets the view to
//! draw (see [`crate::room`]).
//!
//! Every reply is an object with `ok`. A refused request (an illegal move, a
//! state the rules could not have produced, an unknown game) answers
//! `{"ok":false,"error":"..."}` and never panics, so a host can pass on what
//! a player or a peer sent without checking it first.

use serde::Deserialize;
use serde_json::{json, Value};

use crate::games;
use crate::room::{self, Snapshot};
use crate::session::{self, Effect, Match, Profile, Step};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    /// The games on offer.
    Games,
    /// A new game. `last` is the match it follows, if any, and `profile` what
    /// the host stored for the person. Either may be missing, or left over
    /// from an older version that no longer reads or names a game that is
    /// gone, and the person then starts afresh. `game` names which game,
    /// where there is a choice to make.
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
    /// A pause the host was asked for is over: `effect` is the one it waited
    /// for, handed back as it came.
    Wake {
        #[serde(rename = "match")]
        current: Match,
        effect: Effect,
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
    /// What a server said of a room, as it came: the reply is the view to
    /// draw for it, or a refusal where the rules could not have produced it.
    Watch { snapshot: Snapshot },
}

pub fn handle(request: &str) -> String {
    let reply = match answer(request) {
        Ok(reply) => reply,
        Err(error) => json!({ "ok": false, "error": error }),
    };
    reply.to_string()
}

fn answer(request: &str) -> Result<Value, String> {
    let unreadable = |error: serde_json::Error| format!("unreadable request: {error}");
    let asked: Value = serde_json::from_str(request).map_err(unreadable)?;
    // Beside any request, a host says whether it can reach a game server.
    // One that cannot, or does not say, is not offered a game against
    // someone far away.
    let can_go_online = asked.get("online").and_then(Value::as_bool) == Some(true);
    let request: Request = serde_json::from_value(asked).map_err(unreadable)?;

    let step = match request {
        Request::Games => {
            let list: Vec<_> = games::ALL.iter().map(|game| game.info()).collect();
            return Ok(json!({ "ok": true, "games": list }));
        }
        Request::Watch { snapshot } => {
            let view = room::watch(&snapshot)?;
            return Ok(json!({ "ok": true, "view": view }));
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
        Request::Wake {
            current,
            effect,
            profile,
            seed,
        } => session::wake(current, effect, Profile::read(profile), seed),
        Request::Choose {
            current,
            setting,
            option,
            profile,
            seed,
        } => session::choose(current, &setting, &option, Profile::read(profile), seed),
    }?;

    told(step, can_go_online)
}

fn told(mut step: Step, can_go_online: bool) -> Result<Value, String> {
    if !can_go_online {
        session::offline(&mut step.view);
    }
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
        assert_eq!(
            reply["games"][1],
            json!({
                "id": "fourinarow", "title": "Four in a Row", "word": "four in a row",
                "players": 2, "hasBot": true,
            })
        );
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

        // The pause over, the host hands back the effect it waited for.
        let answered = ask(json!({
            "op": "wake", "match": pressed["match"], "effect": pressed["effects"][0],
            "profile": pressed["profile"], "seed": 1,
        }));
        assert_eq!(answered["ok"], true);
        assert_eq!(answered["match"]["revision"], 2);

        let harder = ask(json!({
            "op": "choose", "match": answered["match"], "setting": "level", "option": "hard",
            "profile": answered["profile"],
        }));
        assert_eq!(harder["profile"]["level"], "hard");
        // The setting is found by its id: which others stand before it is not
        // this test's to know.
        let level = harder["view"]["settings"]
            .as_array()
            .unwrap()
            .iter()
            .find(|setting| setting["id"] == "level")
            .unwrap();
        assert_eq!(
            level["options"][2],
            json!({ "id": "hard", "word": "hard", "isChosen": true })
        );

        // The next game follows this one: the bot opens it.
        let next =
            ask(json!({ "op": "open", "last": harder["match"], "profile": harder["profile"] }));
        assert_eq!(next["match"]["first"], 1);
        assert_eq!(next["profile"]["level"], "hard");
    }

    #[test]
    fn a_host_changes_game_as_it_sets_anything_else() {
        let opened = ask(json!({ "op": "open", "seed": 7 }));
        assert_eq!(opened["view"]["game"], "tictactoe");
        let games = opened["view"]["settings"]
            .as_array()
            .unwrap()
            .iter()
            .find(|setting| setting["id"] == "game")
            .unwrap();
        assert_eq!(
            games["options"][1],
            json!({ "id": "fourinarow", "word": "four in a row", "isChosen": false })
        );

        // The option's id goes back as any other does.
        let other = ask(json!({
            "op": "choose", "match": opened["match"], "setting": "game", "option": "fourinarow",
            "profile": opened["profile"], "seed": 3,
        }));
        assert_eq!(other["ok"], true);
        assert_eq!(other["view"]["game"], "fourinarow");
        assert_eq!(other["view"]["board"]["cols"], 7);
        assert_eq!(other["view"]["board"]["upright"], true);
        assert_eq!(other["profile"]["game"], "fourinarow");

        // A press anywhere on a column drops a disc in it, and the view says
        // on which cell it would land: the lowest free one.
        let pressed = &other["view"]["board"]["cells"][3];
        assert_eq!(pressed["action"], json!({ "column": 3 }));
        assert_eq!(
            pressed["ghost"],
            json!({ "glyph": "●", "tone": 0, "at": 38 })
        );
        let dropped = ask(json!({
            "op": "press", "match": other["match"], "action": pressed["action"],
            "profile": other["profile"],
        }));
        assert_eq!(dropped["view"]["board"]["cells"][38]["glyph"], "●");

        // A session that starts later opens the game that was chosen.
        let later = ask(json!({ "op": "open", "profile": dropped["profile"] }));
        assert_eq!(later["match"]["game"], "fourinarow");
    }

    #[test]
    fn a_room_is_drawn_from_what_its_server_said() {
        let said = json!({
            "room": "K7QF2M", "game": "tictactoe", "seat": 1, "revision": 3,
            "isFull": true, "isOtherAway": false,
            "state": { "marks": [[4], []], "toMove": 1, "winner": null },
        });
        let reply = ask(json!({ "op": "watch", "snapshot": said }));
        assert_eq!(reply["ok"], true);
        assert_eq!(reply["view"]["board"]["cells"][4]["glyph"], "X");
        assert_eq!(
            reply["view"]["board"]["cells"][0]["action"],
            json!({ "cell": 0 })
        );
        // The modes say the game is online, and offer the way back.
        assert_eq!(reply["view"]["settings"][0]["id"], "mode");
        assert_eq!(reply["view"]["settings"][0]["options"][1]["isChosen"], true);

        // What no game leads to is refused, and nothing panics.
        let mut wrong = said.clone();
        wrong["state"]["marks"] = json!([[4, 4], []]);
        assert_eq!(
            ask(json!({ "op": "watch", "snapshot": wrong }))["ok"],
            false
        );
        assert_eq!(ask(json!({ "op": "watch", "snapshot": {} }))["ok"], false);
    }

    #[test]
    fn a_host_is_offered_a_game_online_only_where_it_says_it_can_go() {
        let ids = |reply: &Value| -> Vec<String> {
            reply["view"]["settings"]
                .as_array()
                .unwrap()
                .iter()
                .map(|setting| setting["id"].as_str().unwrap().to_owned())
                .collect()
        };

        // Said nothing, or said no: one mode, and so none shown.
        assert_eq!(ids(&ask(json!({ "op": "open" }))), ["level", "game"]);
        assert_eq!(
            ids(&ask(json!({ "op": "open", "online": false }))),
            ["level", "game"]
        );
        assert_eq!(
            ids(&ask(json!({ "op": "open", "online": "yes" }))),
            ["level", "game"]
        );

        // Said yes: the choice is on the board, and stays on it move after move.
        let opened = ask(json!({ "op": "open", "online": true }));
        assert_eq!(ids(&opened), ["mode", "level", "game"]);
        assert_eq!(
            opened["view"]["settings"][0]["options"][1],
            json!({ "id": "online", "word": "online", "isChosen": false })
        );
        let action = opened["view"]["board"]["cells"][4]["action"].clone();
        let pressed = ask(json!({
            "op": "press", "match": opened["match"], "action": action, "online": true,
        }));
        assert_eq!(ids(&pressed), ["mode", "level", "game"]);
        // Choosing it is not asked of the engine: the host goes and finds a room.
        let chosen = ask(json!({
            "op": "choose", "match": pressed["match"], "setting": "mode", "option": "online",
            "online": true,
        }));
        assert_eq!(chosen["ok"], false);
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
            json!({ "mode": "bot", "level": "medium", "scores": {} })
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
            json!({
                "op": "wake", "match": opened["match"],
                "effect": { "kind": "bot", "afterMs": 450 },
            })
            .to_string(),
            // An effect the engine never hands out.
            json!({ "op": "wake", "match": opened["match"], "effect": { "kind": "nap" } })
                .to_string(),
            // Two marks on one cell: no game reaches this.
            json!({
                "op": "press", "action": { "cell": 1 },
                "match": broken(json!({ "marks": [[0], [0]], "toMove": 0, "winner": null })),
            })
            .to_string(),
            // A cell off the board.
            json!({
                "op": "press", "action": { "cell": 1 },
                "match": broken(json!({ "marks": [[42], []], "toMove": 0, "winner": null })),
            })
            .to_string(),
            // A move of another game, and a game the engine does not have.
            json!({ "op": "press", "match": opened["match"], "action": { "column": 3 } })
                .to_string(),
            json!({ "op": "choose", "match": opened["match"], "setting": "game", "option": "chess" })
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
