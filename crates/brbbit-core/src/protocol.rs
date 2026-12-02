//! The one door into the engine: a JSON request in, a JSON reply out.
//!
//! Every reply is an object with `ok`. A refused request (an illegal move, a
//! state the rules could not have produced, an unknown game) answers
//! `{"ok":false,"error":"..."}` and never panics, so a host can pass on what
//! a player or a peer sent without checking it first.

use serde::Deserialize;
use serde_json::{json, Value};

use crate::game::{Level, Player, Setup};
use crate::games;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    /// The games on offer.
    Games,
    /// A fresh game: its state and first view. `first` is the seat that
    /// moves first, 0 when left out.
    New {
        game: String,
        #[serde(default)]
        seed: u64,
        #[serde(default)]
        first: Player,
    },
    /// One move: the next state and view.
    Act {
        game: String,
        state: Value,
        action: Value,
    },
    /// The built-in opponent's choice for the side to move.
    Bot {
        game: String,
        state: Value,
        level: Level,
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
    let game = |id: &str| games::find(id).ok_or_else(|| format!("no game named {id:?}"));

    Ok(match request {
        Request::Games => {
            let list: Vec<_> = games::ALL.iter().map(|game| game.info()).collect();
            json!({ "ok": true, "games": list })
        }
        Request::New {
            game: id,
            seed,
            first,
        } => {
            let (state, view) = game(&id)?.new_game(Setup { first }, seed)?;
            json!({ "ok": true, "state": state, "view": view })
        }
        Request::Act {
            game: id,
            state,
            action,
        } => {
            let (state, view) = game(&id)?.act(state, action)?;
            json!({ "ok": true, "state": state, "view": view })
        }
        Request::Bot {
            game: id,
            state,
            level,
            seed,
        } => {
            let action = game(&id)?.bot(state, level, seed)?;
            json!({ "ok": true, "action": action })
        }
    })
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
    fn plays_a_move_and_asks_the_bot_for_the_next() {
        let fresh = ask(json!({ "op": "new", "game": "tictactoe", "seed": 7 }));
        assert_eq!(fresh["view"]["status"]["kind"], "playing");
        assert_eq!(fresh["view"]["board"]["cells"].as_array().unwrap().len(), 9);

        // A host sends back the action it found on the cell it drew.
        let action = fresh["view"]["board"]["cells"][4]["action"].clone();
        let moved = ask(json!({
            "op": "act", "game": "tictactoe", "state": fresh["state"], "action": action,
        }));
        assert_eq!(moved["view"]["board"]["cells"][4]["glyph"], "X");
        assert_eq!(moved["view"]["status"]["toMove"], 1);

        let bot = ask(json!({
            "op": "bot", "game": "tictactoe", "state": moved["state"], "level": "hard", "seed": 1,
        }));
        let reply = ask(json!({
            "op": "act", "game": "tictactoe", "state": moved["state"], "action": bot["action"],
        }));
        assert_eq!(reply["ok"], true);
        assert_eq!(reply["view"]["turn"], 2);
    }

    #[test]
    fn starts_with_the_seat_asked_for() {
        let fresh = ask(json!({ "op": "new", "game": "tictactoe", "first": 1 }));
        assert_eq!(fresh["view"]["status"]["toMove"], 1);
        // The first mark on the board is then an O.
        let moved = ask(json!({
            "op": "act", "game": "tictactoe", "state": fresh["state"], "action": { "cell": 4 },
        }));
        assert_eq!(moved["view"]["board"]["cells"][4]["glyph"], "O");
        assert_eq!(moved["view"]["status"]["toMove"], 0);
    }

    #[test]
    fn refuses_bad_input_without_panicking() {
        for request in [
            "not json".to_string(),
            // A seat the game does not have.
            json!({ "op": "new", "game": "tictactoe", "first": 2 }).to_string(),
            json!({ "op": "new", "game": "chess" }).to_string(),
            json!({ "op": "act", "game": "tictactoe", "state": {}, "action": {} }).to_string(),
            // Two marks on one cell: no game reaches this.
            json!({
                "op": "act", "game": "tictactoe",
                "state": { "marks": [[0], [0]], "toMove": 0, "turn": 2, "winner": null },
                "action": { "cell": 1 },
            })
            .to_string(),
            // A cell off the board.
            json!({
                "op": "bot", "game": "tictactoe", "level": "easy",
                "state": { "marks": [[42], []], "toMove": 1, "turn": 1, "winner": null },
            })
            .to_string(),
        ] {
            let reply: Value = serde_json::from_str(&handle(&request)).unwrap();
            assert_eq!(reply["ok"], false, "{request}");
            assert!(reply["error"].is_string());
        }
    }
}
