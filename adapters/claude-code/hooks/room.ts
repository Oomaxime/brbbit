// The mod's side of a room: a game against someone far away.
//
// A server keeps the room and is the referee (crates/brbbit-server). This is
// the one file of the mod that reaches the network, and all it ever sends is
// a room's code, the seat's key, a move, and with each request for a seat
// which game it is for and a random ticket. Nothing of the session goes with
// them: the mod is never handed the conversation, so it has none to send.
//
// What the server answers is not drawn. It is handed to the engine, which
// refuses what the rules could not have produced and writes the view itself
// (crates/brbbit-core/src/room.rs). A server that has gone wrong can show a
// position the rules allow, and no words of its own.
//
// Function declarations throughout: Claude Code follows `$` out of the hooks
// module only into those.

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Json, Seated } from '../types'
import { ask } from './engine'
import type { MatchView } from './protocol'
import { showBot } from './shown'

/** The seat this session holds in a room, and what the board shows of it. */
export type Seat = {
  /** The server that keeps the room. */
  server: string
  code: string
  /** What lets this session, and no other, play for the seat. */
  key: string
  /** What the server last said of the room, as it came. */
  said: Json
  view: MatchView
}

/** How asking the server went. */
export type Outcome =
  | { ok: true; code: string }
  // `already`: a seat is being asked for, and this asking was dropped.
  // `unknown`: the game is one that the server, or this engine, does not
  // have: one of the two is older than the other.
  | { ok: false; why: 'missing' | 'full' | 'busy' | 'unreachable' | 'already' | 'unknown' }

const seat = atom({ plugin: 'brbbit', key: 'room' } as const, null, { shape: 'room-1' })

// Whether the game being played in the room is the last: Claude is done, and
// the seat is given up when the game ends. A game against someone is never
// cut short.
const isLastGame = atom({ plugin: 'brbbit', key: 'isLastGame' } as const, false)

/** How often the room is asked about, while it is held. */
const LOOK_EVERY_MS = 1500
/** How far that stretches while the server does not answer, or says to slow down. */
const LOOK_AT_MOST_MS = 12_000
/** How long an opponent is waited for before the person is given back to the bot. */
const SEEK_FOR_MS = 30_000
/** How long an opponent met by chance may be away before the seat is given up. */
const ALONE_FOR_MS = 20_000
/** How long the result of the last game stays up before the seat is given up. */
const SHOW_RESULT_MS = 1800
/** How long the server is given to answer. */
const PATIENCE_MS = 8000
/** No answer about a room is longer than a few hundred bytes. */
const LONGEST_ANSWER = 16_384

const CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/
const KEY = /^[0-9a-f]{32}$/
// A game's id, as the engine writes one. Nothing else is sent as a game.
const GAME = /^[a-z0-9]{1,32}$/

// Which watch is the live one. A module variable: a reload starts it over,
// and `watchRoom` starts a new watch, which the old one's waits then find.
let watch = 0
// How long the room held has been waiting for an opponent, of all the looks
// that found it so.
let sought = 0
// How long the opponent met by chance has been away, likewise.
let alone = 0
// Whether a seat is being asked for, and whether a move is being sent: one of
// each at a time.
let isEntering = false
let isPressing = false
// The seat whose giving up is arranged, so that it is arranged once.
let ending: string | null = null

/** A room's code as a person may have typed it, or null where it is not one. */
export function codeFrom(typed: string) {
  const code = typed.trim().toUpperCase()

  return CODE.test(code) ? code : null
}

/**
 * The server's address as the options give it, or null where it is unset or
 * not one to send a key to: the key is all that keeps a seat, so it travels
 * over https, or over http to this machine alone, where someone tries their
 * own server.
 */
export function serverFrom(option: unknown) {
  const address = typeof option === 'string' ? option.trim().replace(/\/+$/, '') : ''
  const isSafe =
    /^https:\/\/[^\s/?#@]+$/.test(address) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(address)

  return isSafe ? address : null
}

/**
 * The seat held, or null. Read while a hook draws, it subscribes the drawing:
 * the board redraws when the room changes.
 */
export async function roomIn($: EngineInterface): Promise<Seat | null> {
  return (await read($, seat)) as unknown as Seat | null
}

/** One request to the server. A status of 0 stands for no answer at all. */
async function send(
  $: EngineInterface,
  server: string,
  method: string,
  path: string,
  key: string | null,
  body: Json | null,
) {
  const headers: Record<string, string> = {}
  if (key !== null) {
    headers.authorization = `Bearer ${key}`
  }
  if (body !== null) {
    headers['content-type'] = 'application/json'
  }

  const response = await $.http
    .fetch(`${server}${path}`, {
      method,
      headers,
      ...(body === null ? {} : { body: JSON.stringify(body) }),
      timeoutMs: PATIENCE_MS,
      // The server answers where it is asked. One that sends the key
      // elsewhere is not followed.
      redirect: 'manual',
    })
    .catch(() => null)

  if (response === null || response.text.length > LONGEST_ANSWER) {
    return { status: 0, answer: null }
  }
  try {
    return { status: response.status, answer: JSON.parse(response.text || 'null') as Json }
  } catch {
    return { status: response.status, answer: null }
  }
}

function fieldOf(answer: Json, name: string): Json {
  return typeof answer === 'object' && answer !== null && !Array.isArray(answer)
    ? (answer[name] ?? null)
    : null
}

/**
 * Keeps what the server said of the room, once the engine has made a view of
 * it. What the engine refuses is dropped, and the board stays as it was.
 * `isNew` seats this session in the room; otherwise the answer is kept only
 * while the session still holds that seat.
 */
async function take(
  $: EngineInterface,
  held: Omit<Seat, 'said' | 'view'>,
  said: Json,
  isNew: boolean,
) {
  if (fieldOf(said, 'room') !== held.code) {
    return false
  }
  const drawn = await ask<{ view: MatchView }>($, { op: 'watch', snapshot: said }).catch(
    () => null,
  )
  if (drawn === null) {
    return false
  }

  await update($, seat, now => {
    const current = now as unknown as Seat | null
    const isStillHeld = current !== null && current.code === held.code && current.key === held.key

    return isNew || isStillHeld
      ? ({ ...held, said, view: drawn.view } as unknown as Seated)
      : now
  })
  await endIfOver($, held.key, drawn.view)

  return true
}

/**
 * Claude is done. A game being played goes on to its end, and is the last:
 * when it is over, its result stays up a moment and the seat is given up. A
 * room where nobody has come yet for a game with anyone is left at once, as
 * there is no game to wait for. One where a friend is expected is kept.
 */
export async function finishAfterThisGame($: EngineInterface) {
  const held = await roomIn($)

  if (held === null) {
    return
  }
  if (fieldOf(held.said, 'isPublic') === true && fieldOf(held.said, 'isFull') !== true) {
    await leaveRoom($)

    return
  }
  await update($, isLastGame, () => true)
  await endIfOver($, held.key, held.view)
}

/** Claude works again: the room goes on, one game after another. */
export async function goOnPlaying($: EngineInterface) {
  await update($, isLastGame, () => false)
}

/** Arranges for the seat to be given up, where its last game is over. */
async function endIfOver($: EngineInterface, key: string, view: MatchView) {
  if (!view.isOver || ending === key || !(await read($, isLastGame))) {
    return
  }
  ending = key
  $.clock.after(SHOW_RESULT_MS, () => {
    void endNow($, key).catch(() => undefined)
  })
}

async function endNow($: EngineInterface, key: string) {
  const held = await roomIn($)

  ending = null
  // Still that seat, and Claude has not gone back to work in the meantime.
  if (held !== null && held.key === key && (await read($, isLastGame))) {
    await leaveRoom($)
  }
}

/** Takes a seat from what the server answered to opening or joining a room. */
async function sit($: EngineInterface, server: string, answer: Json): Promise<Outcome> {
  const key = fieldOf(answer, 'key')
  const said = fieldOf(answer, 'snapshot')
  const code = fieldOf(said, 'room')

  if (typeof key !== 'string' || !KEY.test(key) || typeof code !== 'string' || !CODE.test(code)) {
    return { ok: false, why: 'unreachable' }
  }
  if (!(await take($, { server, code, key }, said, true))) {
    // A seat was given, and this engine cannot play in it. It is given back
    // at once, so that nobody is left across from a board that never opens.
    await send($, server, 'DELETE', `/v1/rooms/${code}/seat`, key, null)

    return { ok: false, why: (await hasGame($, fieldOf(said, 'game'))) ? 'unreachable' : 'unknown' }
  }
  watchRoom($)

  return { ok: true, code }
}

/**
 * Whether this engine has the game of this id. A room may be of a game added
 * since this copy of the mod was installed.
 */
async function hasGame($: EngineInterface, id: Json) {
  const known = await ask<{ games: { id: string }[] }>($, { op: 'games' }).catch(() => null)

  return known === null || known.games.some(game => game.id === id)
}

/**
 * What a refusal means. A conflict is a room that is full, for someone who
 * joins one; for someone who asks for a room or an opponent it is a game the
 * server will not open, which is one it does not have.
 */
function refusalOf(status: number, isJoining: boolean): Outcome {
  if (status === 404) {
    return { ok: false, why: 'missing' }
  }
  if (status === 409) {
    return { ok: false, why: isJoining ? 'full' : 'unknown' }
  }

  return { ok: false, why: status === 429 || status === 503 ? 'busy' : 'unreachable' }
}

/**
 * A name for one asking for a seat, of this session's own making. The request
 * may reach the server more than once, sent again by whatever carries it: the
 * server gives a ticket the one seat however often it arrives.
 */
function newTicket() {
  const numbers = new Uint32Array(4)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(numbers)
  } else {
    numbers.forEach((_, index) => {
      numbers[index] = Math.floor(Math.random() * 0x1_0000_0000)
    })
  }

  return [...numbers].map(number => number.toString(16).padStart(8, '0')).join('')
}

/**
 * Asks the server for a seat, at `path`, and takes the one it gives. `game`
 * is the id of the game the seat is for, where the asker has a say: a room
 * that is joined has its game already.
 *
 * One asking at a time. A click can reach this more than once before the
 * first answer is back, and each answer would otherwise be a seat: the
 * session would hold the last, and leave someone waiting across from each of
 * the others.
 */
async function enter(
  $: EngineInterface,
  server: string,
  path: string,
  game: string | null,
  isJoining = false,
): Promise<Outcome> {
  if (isEntering) {
    return { ok: false, why: 'already' }
  }
  isEntering = true
  try {
    await leaveRoom($)
    const asking: { [key: string]: Json } = { ticket: newTicket() }
    if (game !== null && GAME.test(game)) {
      asking.game = game
    }
    const { status, answer } = await send($, server, 'POST', path, null, asking)

    return status === 201 ? await sit($, server, answer) : refusalOf(status, isJoining)
  } finally {
    isEntering = false
  }
}

/**
 * Opens a room on `server` for the game of this id, and seats this session
 * in it. With no game named, the server opens its first.
 */
export function openRoom(
  $: EngineInterface,
  server: string,
  game: string | null,
): Promise<Outcome> {
  return enter($, server, '/v1/rooms', game)
}

/**
 * Seats this session across from anyone who wants the game of this id:
 * whoever is waiting for an opponent at it, or nobody yet. The wait is not
 * for ever (`SEEK_FOR_MS`).
 */
export function meetOpponent(
  $: EngineInterface,
  server: string,
  game: string | null,
): Promise<Outcome> {
  return enter($, server, '/v1/seats', game)
}

/** Seats this session in the room of this code, at whatever game it is of. */
export function joinRoom($: EngineInterface, server: string, code: string): Promise<Outcome> {
  return enter($, server, `/v1/rooms/${code}/seats`, null, true)
}

/** Plays the cell of this index, where the view says a press plays it. */
export async function pressInRoom($: EngineInterface, index: number) {
  const held = await roomIn($)
  const action = held?.view.board.cells[index]?.action

  if (held === null || action === undefined || action === null || isPressing) {
    return
  }
  isPressing = true
  try {
    const { status, answer } = await send(
      $,
      held.server,
      'POST',
      `/v1/rooms/${held.code}/moves`,
      held.key,
      { action },
    )
    // A move the server refuses changes nothing: the next look says where
    // the room stands.
    if (status === 200) {
      await take($, held, fieldOf(answer, 'snapshot'), false)
    }
  } finally {
    isPressing = false
  }
}

/** Gives the seat up, and tells the server so that the other is not left waiting. */
export async function leaveRoom($: EngineInterface) {
  const held = await roomIn($)

  if (held === null) {
    return
  }
  watch += 1
  ending = null
  await update($, seat, () => null)
  await update($, isLastGame, () => false)
  // Told once and not insisted on: a server that does not hear it finds the
  // seat quiet soon enough.
  await send($, held.server, 'DELETE', `/v1/rooms/${held.code}/seat`, held.key, null)
}

/**
 * Asks about the room now and then for as long as the seat is held: that is
 * how the other's moves arrive, and how the server knows this seat is still
 * there. Runs when a seat is taken and at each start, as a reload loses the
 * waits.
 */
export function watchRoom($: EngineInterface) {
  watch += 1
  sought = 0
  alone = 0
  lookLater($, watch, LOOK_EVERY_MS)
}

function lookLater($: EngineInterface, mine: number, wait: number) {
  $.clock.after(wait, () => {
    void look($, mine, wait).catch(() => undefined)
  })
}

async function look($: EngineInterface, mine: number, waited: number) {
  const held = await roomIn($)

  if (mine !== watch || held === null) {
    return
  }
  const { status, answer } = await send($, held.server, 'GET', `/v1/rooms/${held.code}`, held.key, null)
  if (mine !== watch) {
    return
  }

  if (status === 404 || status === 401) {
    // The room is gone: dropped for being idle, or the server started again.
    await update($, seat, now => {
      const current = now as unknown as Seat | null

      return current !== null && current.key === held.key ? null : now
    })
    $.ui.toast('The room has closed.')

    return
  }
  if (status === 200) {
    const said = fieldOf(answer, 'snapshot')

    // The other gave their seat up, and will not be back in it: there is
    // nobody to wait for. The bot's board takes the room's place, unless
    // Claude is done and this board was only waiting for the game to end.
    if (fieldOf(said, 'isOtherGone') === true) {
      const wasLastGame = await read($, isLastGame)

      await leaveRoom($)
      if (!wasLastGame) {
        await showBot($)
      }
      $.ui.toast('Your opponent has left.')

      return
    }
    await take($, held, said, false)

    // A room opened for anyone, and nobody in it yet: there may be nobody
    // around. After a while the seat is given up, and the person told.
    const isSeeking = fieldOf(said, 'isPublic') === true && fieldOf(said, 'isFull') === false
    sought = isSeeking ? sought + waited : 0
    if (sought >= SEEK_FOR_MS) {
      await leaveRoom($)
      $.ui.toast('Nobody is around right now.')

      return
    }

    // An opponent met by chance who has gone quiet is not waited for long: a
    // stranger owes nobody a game. A friend may come back, and is waited for.
    const isAlone =
      fieldOf(said, 'isPublic') === true &&
      fieldOf(said, 'isFull') === true &&
      fieldOf(said, 'isOtherAway') === true
    alone = isAlone ? alone + waited : 0
    if (alone >= ALONE_FOR_MS) {
      await leaveRoom($)
      $.ui.toast('Your opponent has left.')

      return
    }
    lookLater($, mine, LOOK_EVERY_MS)

    return
  }
  // No answer, or told to slow down: ask again, less and less often.
  lookLater($, mine, Math.min(waited * 2, LOOK_AT_MOST_MS))
}
