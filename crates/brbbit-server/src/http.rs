//! The server's door: a few routes, JSON in and JSON out.
//!
//! ```text
//! POST   /v1/rooms                 open a room            -> 201 { key, snapshot }
//! POST   /v1/seats                 a seat across from     -> 201 { key, snapshot }
//!                                  anyone who is waiting
//! POST   /v1/rooms/{code}/seats    take a seat in it      -> 201 { key, snapshot }
//! GET    /v1/rooms/{code}          where the room stands  -> 200 { snapshot }
//! POST   /v1/rooms/{code}/moves    { action }: a move     -> 200 { snapshot }
//! DELETE /v1/rooms/{code}/seat     give the seat up       -> 204
//! ```
//!
//! The last three take the seat's key, as `Authorization: Bearer <key>`. A
//! refusal answers `{ "error": "..." }` under a status that says what kind.
//!
//! What stands between a request and a room is here: how much one address
//! may ask, how large a request may be and how long it may take. Whoever
//! runs the server pays for what it does, so each of these has a ceiling.

use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Request, State};
use axum::http::header::{AUTHORIZATION, CACHE_CONTROL, RETRY_AFTER};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use brbbit_core::room::{is_code, Snapshot};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::rooms::{Entered, Limits, Refusal, Rooms};
use crate::throttle::{Allowance, Source, Throttle};

/// The largest request the server reads. A move is a few dozen bytes.
const BODY_LIMIT: usize = 2048;

/// How long a request may take, body and all, before it is dropped.
const PATIENCE: Duration = Duration::from_secs(10);

/// What a request costs its source. Opening a room makes the server keep
/// something, so it costs as much as ten moves.
const COST: u32 = 1;
const COST_OF_A_ROOM: u32 = 10;

/// How the server is set up.
#[derive(Debug, Clone, Default)]
pub struct Settings {
    pub limits: Limits,
    pub allowance: Allowance,
    /// The header in which a proxy the server sits behind writes the address
    /// a request came from. Without one, the address is the connection's.
    ///
    /// Name it only where every request comes through that proxy: anyone
    /// reaching the server directly could write whatever they like in it.
    pub address_header: Option<HeaderName>,
}

pub struct Server {
    rooms: Mutex<Rooms>,
    throttle: Mutex<Throttle>,
    address_header: Option<HeaderName>,
    started: Instant,
}

impl Server {
    pub fn new(settings: Settings) -> Arc<Server> {
        Arc::new(Server {
            rooms: Mutex::new(Rooms::new(settings.limits)),
            throttle: Mutex::new(Throttle::new(settings.allowance)),
            address_header: settings.address_header,
            started: Instant::now(),
        })
    }

    /// The server's time: milliseconds since it started, which never go back.
    fn now(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    // A request that panicked while it held the rooms leaves them as they
    // were between two of its steps, each of which leaves them sound: the
    // others go on with them.
    fn rooms(&self) -> MutexGuard<'_, Rooms> {
        self.rooms
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn throttle(&self) -> MutexGuard<'_, Throttle> {
        self.throttle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Drops what is no longer needed: the rooms nobody asks about, and the
    /// addresses that have been quiet. Called now and then.
    pub fn sweep(&self) {
        let now = self.now();
        self.rooms().sweep(now);
        self.throttle().sweep(now);
    }

    /// How many rooms are held and how many addresses are followed.
    pub fn counts(&self) -> (usize, usize) {
        (self.rooms().count(), self.throttle().count())
    }
}

/// A number nobody can predict, from the system.
fn draw() -> u64 {
    let mut bytes = [0; 8];
    // Without it no key is a secret. Better to answer nothing than to hand
    // out seats anyone could take.
    getrandom::fill(&mut bytes).expect("the system gives random bytes");
    u64::from_le_bytes(bytes)
}

fn refuse(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        match self {
            Refusal::NoRoom => refuse(StatusCode::NOT_FOUND, "there is no such room"),
            Refusal::NoSeat => refuse(StatusCode::UNAUTHORIZED, "that key opens no seat here"),
            Refusal::Full => refuse(
                StatusCode::SERVICE_UNAVAILABLE,
                "the server is full, try again later",
            ),
            Refusal::Refused(why) => refuse(StatusCode::CONFLICT, &why),
        }
    }
}

fn entered(entered: Entered) -> Response {
    let body = json!({ "key": entered.key, "snapshot": entered.snapshot });
    (StatusCode::CREATED, Json(body)).into_response()
}

fn told(snapshot: Snapshot) -> Response {
    Json(json!({ "snapshot": snapshot })).into_response()
}

/// The key a request carries, or nothing.
fn key_of(headers: &HeaderMap) -> &str {
    headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("")
}

/// A body read as a JSON object. An empty one reads as an empty object, so
/// a request with nothing to say need not say it.
fn read<T: for<'de> Deserialize<'de>>(body: &Bytes) -> Result<T, Response> {
    let text: &[u8] = if body.is_empty() { b"{}" } else { body };
    serde_json::from_slice::<Value>(text)
        .ok()
        // A list would read as the fields in order: only an object will do.
        .filter(Value::is_object)
        .and_then(|object| serde_json::from_value(object).ok())
        .ok_or_else(|| {
            refuse(
                StatusCode::BAD_REQUEST,
                "the request is not the JSON expected",
            )
        })
}

/// What a request for a seat may say.
#[derive(Deserialize)]
struct Asking {
    /// Which game to open a room for, or to meet someone at, by its id. The
    /// first there is without it. A room that is joined has its game already.
    #[serde(default)]
    game: Option<String>,
    /// A name the asker gives this asking, of its own making. A request for
    /// a seat can reach the server more than once; with a ticket, it is given
    /// the one seat however often it arrives.
    #[serde(default)]
    ticket: Option<String>,
}

impl Asking {
    /// The request read from `body`, refused where its ticket is not one: a
    /// ticket is kept for as long as its room, so it is short and plain.
    fn read(body: &Bytes) -> Result<Asking, Response> {
        let asking: Asking = read(body)?;
        let is_plain = asking.ticket.as_deref().is_none_or(|ticket| {
            (16..=64).contains(&ticket.len())
                && ticket
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        });
        if is_plain {
            Ok(asking)
        } else {
            Err(refuse(StatusCode::BAD_REQUEST, "that is not a ticket"))
        }
    }
}

#[derive(Deserialize)]
struct Move {
    action: Value,
}

async fn open(State(server): State<Arc<Server>>, body: Bytes) -> Response {
    let asked = match Asking::read(&body) {
        Ok(asked) => asked,
        Err(refusal) => return refusal,
    };
    let now = server.now();
    let opened = server.rooms().open(
        asked.game.as_deref(),
        asked.ticket.as_deref(),
        now,
        &mut draw,
    );

    opened.map_or_else(Refusal::into_response, entered)
}

async fn meet(State(server): State<Arc<Server>>, body: Bytes) -> Response {
    let asked = match Asking::read(&body) {
        Ok(asked) => asked,
        Err(refusal) => return refusal,
    };
    let now = server.now();
    let met = server.rooms().meet(
        asked.game.as_deref(),
        asked.ticket.as_deref(),
        now,
        &mut draw,
    );

    met.map_or_else(Refusal::into_response, entered)
}

async fn join(
    State(server): State<Arc<Server>>,
    Path(code): Path<String>,
    body: Bytes,
) -> Response {
    let asked = match Asking::read(&body) {
        Ok(asked) => asked,
        Err(refusal) => return refusal,
    };
    let now = server.now();
    let joined = server
        .rooms()
        .join(&code, asked.ticket.as_deref(), now, &mut draw);

    joined.map_or_else(Refusal::into_response, entered)
}

async fn look(
    State(server): State<Arc<Server>>,
    Path(code): Path<String>,
    headers: HeaderMap,
) -> Response {
    let now = server.now();
    let seen = server.rooms().look(&code, key_of(&headers), now, &mut draw);

    seen.map_or_else(Refusal::into_response, told)
}

async fn press(
    State(server): State<Arc<Server>>,
    Path(code): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let asked: Move = match read(&body) {
        Ok(asked) => asked,
        Err(refusal) => return refusal,
    };
    let now = server.now();
    let played = server
        .rooms()
        .press(&code, key_of(&headers), asked.action, now, &mut draw);

    played.map_or_else(Refusal::into_response, told)
}

async fn leave(
    State(server): State<Arc<Server>>,
    Path(code): Path<String>,
    headers: HeaderMap,
) -> Response {
    let left = server.rooms().leave(&code, key_of(&headers));

    left.map_or_else(Refusal::into_response, |()| {
        StatusCode::NO_CONTENT.into_response()
    })
}

async fn home() -> &'static str {
    "BRBbit's game server: the referee for games between people far apart.\n\
     https://github.com/Oomaxime/brbbit\n"
}

async fn health() -> &'static str {
    "ok\n"
}

/// The address a request is counted against.
fn source_of(server: &Server, request: &Request) -> Option<Source> {
    let named = server.address_header.as_ref().and_then(|header| {
        request
            .headers()
            .get(header)?
            .to_str()
            .ok()?
            .trim()
            .parse::<IpAddr>()
            .ok()
    });
    let connected = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(address)| address.ip());

    match &server.address_header {
        // Behind a proxy, a request without its header did not come through
        // it as it should have: it is counted against no one, and refused.
        Some(_) => named.map(Source::from),
        None => connected.map(Source::from),
    }
}

/// What every request goes through before it reaches a room: its source's
/// allowance, a limit on how long it may take, and a word to whoever relays
/// the answer not to keep it.
async fn guard(State(server): State<Arc<Server>>, request: Request, next: Next) -> Response {
    // Railway asks after the server's health from inside, with no address.
    let is_free = request.uri().path() == "/health";
    // Asking for an opponent may open a room too.
    let is_opening = request.method() == Method::POST
        && matches!(request.uri().path(), "/v1/rooms" | "/v1/seats");
    let cost = if is_opening { COST_OF_A_ROOM } else { COST };

    if !is_free {
        let Some(source) = source_of(&server, &request) else {
            return refuse(StatusCode::BAD_REQUEST, "the request names no address");
        };
        let now = server.now();
        if !server.throttle().allow(source, cost, now) {
            let mut slow_down = refuse(StatusCode::TOO_MANY_REQUESTS, "too many requests");
            slow_down
                .headers_mut()
                .insert(RETRY_AFTER, HeaderValue::from_static("2"));
            return slow_down;
        }
    }

    let mut response = match tokio::time::timeout(PATIENCE, next.run(request)).await {
        Ok(response) => response,
        Err(_) => refuse(StatusCode::REQUEST_TIMEOUT, "the request took too long"),
    };
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));

    response
}

/// A room's routes answer only to what is written as a code is. Anything
/// else is no room, and is not looked up.
async fn only_codes(Path(code): Path<String>, request: Request, next: Next) -> Response {
    if is_code(&code) {
        next.run(request).await
    } else {
        Refusal::NoRoom.into_response()
    }
}

pub fn app(server: Arc<Server>) -> Router {
    let rooms = Router::new()
        .route("/{code}", get(look))
        .route("/{code}/seats", post(join))
        .route("/{code}/moves", post(press))
        .route("/{code}/seat", delete(leave))
        .layer(middleware::from_fn(only_codes));

    Router::new()
        .route("/", get(home))
        .route("/health", get(health))
        .route("/v1/rooms", post(open))
        .route("/v1/seats", post(meet))
        .nest("/v1/rooms", rooms)
        .fallback(|| async { refuse(StatusCode::NOT_FOUND, "there is nothing here") })
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .layer(middleware::from_fn_with_state(server.clone(), guard))
        .with_state(server)
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;

    const ADDRESS: &str = "x-real-ip";

    /// A server behind a proxy that names the address in `x-real-ip`.
    fn server(allowance: Allowance) -> Arc<Server> {
        Server::new(Settings {
            allowance,
            address_header: Some(HeaderName::from_static(ADDRESS)),
            ..Settings::default()
        })
    }

    struct Reply {
        status: StatusCode,
        headers: HeaderMap,
        body: Value,
    }

    /// One request from `address`, with `key` if there is one.
    async fn ask(
        server: &Arc<Server>,
        address: &str,
        method: &str,
        path: &str,
        key: Option<&str>,
        body: &str,
    ) -> Reply {
        let mut request = axum::http::Request::builder()
            .method(method)
            .uri(path)
            .header(ADDRESS, address);
        if let Some(key) = key {
            request = request.header(AUTHORIZATION, format!("Bearer {key}"));
        }
        let response = app(server.clone())
            .oneshot(request.body(Body::from(body.to_owned())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();

        Reply {
            status,
            headers,
            body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        }
    }

    const ANN: &str = "203.0.113.1";
    const BOB: &str = "203.0.113.2";

    #[tokio::test]
    async fn two_people_open_a_room_and_play_in_it() {
        let server = server(Allowance::default());

        let opened = ask(&server, ANN, "POST", "/v1/rooms", None, "").await;
        assert_eq!(opened.status, StatusCode::CREATED);
        assert_eq!(opened.headers[CACHE_CONTROL], "no-store");
        let code = opened.body["snapshot"]["room"].as_str().unwrap().to_owned();
        let ann = opened.body["key"].as_str().unwrap().to_owned();
        assert_eq!(opened.body["snapshot"]["isFull"], false);

        let seats = format!("/v1/rooms/{code}/seats");
        let joined = ask(&server, BOB, "POST", &seats, None, "").await;
        assert_eq!(joined.status, StatusCode::CREATED);
        let bob = joined.body["key"].as_str().unwrap().to_owned();
        assert_eq!(joined.body["snapshot"]["seat"], 1);

        let room = format!("/v1/rooms/{code}");
        let moves = format!("/v1/rooms/{code}/moves");
        let action = r#"{"action":{"cell":4}}"#;
        // Out of turn, then in turn.
        let early = ask(&server, BOB, "POST", &moves, Some(&bob), action).await;
        assert_eq!(early.status, StatusCode::CONFLICT);
        assert_eq!(early.body["error"], "it is not your move");
        let played = ask(&server, ANN, "POST", &moves, Some(&ann), action).await;
        assert_eq!(played.status, StatusCode::OK);

        let seen = ask(&server, BOB, "GET", &room, Some(&bob), "").await;
        assert_eq!(seen.status, StatusCode::OK);
        assert_eq!(seen.body["snapshot"]["state"]["marks"], json!([[4], []]));
        assert_eq!(seen.body["snapshot"]["seat"], 1);

        // Bob gives his seat up: Ann is told he is away, and the room is
        // dropped when she leaves too.
        let seat = format!("/v1/rooms/{code}/seat");
        let left = ask(&server, BOB, "DELETE", &seat, Some(&bob), "").await;
        assert_eq!(left.status, StatusCode::NO_CONTENT);
        let alone = ask(&server, ANN, "GET", &room, Some(&ann), "").await;
        assert_eq!(alone.body["snapshot"]["isOtherAway"], true);
        assert_eq!(alone.body["snapshot"]["isOtherGone"], true);
        ask(&server, ANN, "DELETE", &seat, Some(&ann), "").await;
        let gone = ask(&server, ANN, "GET", &room, Some(&ann), "").await;
        assert_eq!(gone.status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn two_people_who_ask_for_an_opponent_are_seated_together() {
        let server = server(Allowance::default());

        let ann = ask(&server, ANN, "POST", "/v1/seats", None, "").await;
        assert_eq!(ann.status, StatusCode::CREATED);
        assert_eq!(ann.body["snapshot"]["isPublic"], true);
        assert_eq!(ann.body["snapshot"]["isFull"], false);

        let bob = ask(&server, BOB, "POST", "/v1/seats", None, "").await;
        assert_eq!(bob.status, StatusCode::CREATED);
        assert_eq!(bob.body["snapshot"]["room"], ann.body["snapshot"]["room"]);
        assert_eq!(bob.body["snapshot"]["isFull"], true);
        assert_ne!(bob.body["key"], ann.body["key"]);
        assert_eq!(server.counts().0, 1);

        // Someone who asks for another game is not seated with them, and
        // waits for whoever asks for that one.
        let four = r#"{"game":"fourinarow"}"#;
        let cat = ask(&server, ANN, "POST", "/v1/seats", None, four).await;
        assert_eq!(cat.body["snapshot"]["game"], "fourinarow");
        assert_eq!(cat.body["snapshot"]["isFull"], false);
        let dan = ask(&server, BOB, "POST", "/v1/seats", None, four).await;
        assert_eq!(dan.body["snapshot"]["room"], cat.body["snapshot"]["room"]);
        assert_eq!(dan.body["snapshot"]["isFull"], true);
        assert_eq!(server.counts().0, 2);
        // A friend's room is opened for the game named, and joined as it is.
        let opened = ask(&server, ANN, "POST", "/v1/rooms", None, four).await;
        assert_eq!(opened.body["snapshot"]["game"], "fourinarow");
        let code = opened.body["snapshot"]["room"].as_str().unwrap().to_owned();
        let seats = format!("/v1/rooms/{code}/seats");
        let joined = ask(&server, BOB, "POST", &seats, None, "").await;
        assert_eq!(joined.body["snapshot"]["game"], "fourinarow");
        // A game the server does not have is refused, for a seat as for a room.
        let unknown = ask(
            &server,
            BOB,
            "POST",
            "/v1/seats",
            None,
            r#"{"game":"chess"}"#,
        )
        .await;
        assert_eq!(unknown.status, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn the_wire_is_what_the_mod_reads() {
        // The mod's tests stand a server of their own in this one's place
        // (adapters/claude-code/tests), and the mod reads these names
        // (hooks/room.ts). A name changed here is changed in both.
        let server = server(Allowance::default());
        let names = |value: &Value| -> Vec<String> {
            let mut names: Vec<String> = value.as_object().unwrap().keys().cloned().collect();
            names.sort();
            names
        };
        let told = [
            "game",
            "isFull",
            "isOtherAway",
            "isOtherGone",
            "isPublic",
            "revision",
            "room",
            "seat",
            "state",
        ];

        for path in ["/v1/rooms", "/v1/seats"] {
            let entered = ask(&server, ANN, "POST", path, None, "").await;
            assert_eq!(names(&entered.body), ["key", "snapshot"], "{path}");
            assert_eq!(names(&entered.body["snapshot"]), told, "{path}");
        }

        let opened = ask(&server, BOB, "POST", "/v1/rooms", None, "").await;
        let code = opened.body["snapshot"]["room"].as_str().unwrap().to_owned();
        let key = opened.body["key"].as_str().unwrap().to_owned();
        // A key is 32 characters of hexadecimal, which is what the mod takes.
        assert_eq!(key.len(), 32);
        assert!(key
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')));

        let room = format!("/v1/rooms/{code}");
        let seen = ask(&server, BOB, "GET", &room, Some(&key), "").await;
        assert_eq!(names(&seen.body), ["snapshot"]);
        assert_eq!(names(&seen.body["snapshot"]), told);
        let joined = ask(&server, ANN, "POST", &format!("{room}/seats"), None, "").await;
        assert_eq!(names(&joined.body), ["key", "snapshot"]);
        let moves = format!("{room}/moves");
        let played = ask(
            &server,
            BOB,
            "POST",
            &moves,
            Some(&key),
            r#"{"action":{"cell":4}}"#,
        )
        .await;
        assert_eq!(names(&played.body), ["snapshot"]);
        let refused = ask(&server, BOB, "GET", &room, None, "").await;
        assert_eq!(names(&refused.body), ["error"]);
    }

    #[tokio::test]
    async fn one_asking_sent_three_times_takes_one_seat() {
        let server = server(Allowance {
            burst: 200,
            ..Allowance::default()
        });
        let ann = r#"{"ticket":"0123456789abcdef0123456789abcdef"}"#;
        let bob = r#"{"ticket":"fedcba9876543210fedcba9876543210"}"#;

        let waiting = ask(&server, ANN, "POST", "/v1/seats", None, ann).await;
        let mut seats = Vec::new();
        for _ in 0..3 {
            seats.push(ask(&server, BOB, "POST", "/v1/seats", None, bob).await);
        }
        for seat in &seats {
            assert_eq!(seat.status, StatusCode::CREATED);
            assert_eq!(seat.body["key"], seats[0].body["key"]);
            assert_eq!(
                seat.body["snapshot"]["room"],
                waiting.body["snapshot"]["room"]
            );
            assert_eq!(seat.body["snapshot"]["isFull"], true);
        }
        assert_eq!(server.counts().0, 1);

        // A ticket is short and plain, or it is refused and nobody is seated.
        for ticket in ["short", "with spaces in it, quite long", &"x".repeat(65)] {
            let body = format!(r#"{{"ticket":"{ticket}"}}"#);
            for path in ["/v1/seats", "/v1/rooms"] {
                let refused = ask(&server, ANN, "POST", path, None, &body).await;
                assert_eq!(refused.status, StatusCode::BAD_REQUEST, "{ticket}");
            }
        }
        assert_eq!(server.counts().0, 1);
    }

    #[tokio::test]
    async fn a_room_answers_only_to_its_keys() {
        let server = server(Allowance::default());
        let opened = ask(&server, ANN, "POST", "/v1/rooms", None, "").await;
        let code = opened.body["snapshot"]["room"].as_str().unwrap().to_owned();
        let room = format!("/v1/rooms/{code}");

        for key in [None, Some(""), Some("0123456789abcdef0123456789abcdef")] {
            let refused = ask(&server, BOB, "GET", &room, key, "").await;
            assert_eq!(refused.status, StatusCode::UNAUTHORIZED);
            // A refusal says nothing of the room.
            assert!(refused.body.get("snapshot").is_none());
        }
        // A code nobody was given, and what is not a code at all.
        for path in [
            "/v1/rooms/AAAAAA",
            "/v1/rooms/nope",
            "/v1/rooms/K7QF2O/seats",
        ] {
            let method = if path.ends_with("seats") {
                "POST"
            } else {
                "GET"
            };
            let missing = ask(&server, BOB, method, path, Some("x"), "").await;
            assert_eq!(missing.status, StatusCode::NOT_FOUND, "{path}");
        }
        let nowhere = ask(&server, BOB, "GET", "/v2/anything", None, "").await;
        assert_eq!(nowhere.status, StatusCode::NOT_FOUND);
        assert!(nowhere.body["error"].is_string());
    }

    #[tokio::test]
    async fn what_is_not_the_json_expected_is_refused() {
        let server = server(Allowance::default());

        for body in ["not json", r#"{"game":7}"#, "[]"] {
            let refused = ask(&server, ANN, "POST", "/v1/rooms", None, body).await;
            assert_eq!(refused.status, StatusCode::BAD_REQUEST, "{body}");
        }
        let unknown = ask(
            &server,
            ANN,
            "POST",
            "/v1/rooms",
            None,
            r#"{"game":"chess"}"#,
        )
        .await;
        assert_eq!(unknown.status, StatusCode::CONFLICT);

        // A body larger than any move is not read. It comes from another
        // address: the refusals above were paid for, and Ann has little left.
        let huge = format!(r#"{{"game":"{}"}}"#, "x".repeat(BODY_LIMIT));
        let refused = ask(&server, BOB, "POST", "/v1/rooms", None, &huge).await;
        assert_eq!(refused.status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(server.counts().0, 0);
    }

    #[tokio::test]
    async fn an_address_that_asks_too_much_is_told_to_slow_down() {
        let server = server(Allowance {
            burst: 12,
            per_second: 1,
            sources: 10,
        });

        // A room costs ten: one fits in the allowance, a second does not.
        let first = ask(&server, ANN, "POST", "/v1/rooms", None, "").await;
        assert_eq!(first.status, StatusCode::CREATED);
        let second = ask(&server, ANN, "POST", "/v1/rooms", None, "").await;
        assert_eq!(second.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(second.headers[RETRY_AFTER], "2");
        assert_eq!(server.counts().0, 1);

        // What is left goes on cheaper requests, and then nothing does.
        let code = first.body["snapshot"]["room"].as_str().unwrap().to_owned();
        let key = first.body["key"].as_str().unwrap().to_owned();
        let room = format!("/v1/rooms/{code}");
        for _ in 0..2 {
            let seen = ask(&server, ANN, "GET", &room, Some(&key), "").await;
            assert_eq!(seen.status, StatusCode::OK);
        }
        let stopped = ask(&server, ANN, "GET", &room, Some(&key), "").await;
        assert_eq!(stopped.status, StatusCode::TOO_MANY_REQUESTS);

        // Another address is not made to pay for it.
        let other = ask(&server, BOB, "GET", "/", None, "").await;
        assert_eq!(other.status, StatusCode::OK);
    }

    #[tokio::test]
    async fn a_request_that_names_no_address_is_refused_and_health_is_not_counted() {
        let server = server(Allowance {
            burst: 1,
            per_second: 1,
            sources: 10,
        });
        let bare = |path: &str| {
            let request = axum::http::Request::builder()
                .uri(path)
                .body(Body::empty())
                .unwrap();
            app(server.clone()).oneshot(request)
        };

        // The proxy always names an address: a request without one did not
        // come through it.
        assert_eq!(bare("/").await.unwrap().status(), StatusCode::BAD_REQUEST);
        // The health check comes from inside, as often as it likes.
        for _ in 0..5 {
            assert_eq!(bare("/health").await.unwrap().status(), StatusCode::OK);
        }
        assert_eq!(server.counts().1, 0);
    }
}
