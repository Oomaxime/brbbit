// The game engine: crates/brbbit-core compiled to WebAssembly by
// scripts/build.sh. It keeps nothing between calls, so the state it answers
// is the mod's to store and hand back.

import type { EngineInterface } from 'claude-code'

import type { Json } from '../types'

type Exports = {
  memory: WebAssembly.Memory
  brbbit_alloc: (length: number) => number
  brbbit_free: (pointer: number, length: number) => void
  brbbit_dispatch: (pointer: number, length: number) => number
}

type Reply<T> = ({ ok: true } & T) | { ok: false; error: string }

const encoder = new TextEncoder()
const decoder = new TextDecoder()

// A module variable: a hot reload starts it over, and the next call compiles again.
let loading: Promise<Exports> | undefined

// Function declarations, here and below: the engine follows `$` out of the
// hooks module only into those.
function load($: EngineInterface): Promise<Exports> {
  loading ??= $.wasm
    .compile('./engine.wasm')
    .then(module => WebAssembly.instantiate(module, {}))
    .then(instance => instance.exports as unknown as Exports)

  return loading
}

/**
 * Sends one request and resolves the engine's reply, or rejects with the
 * engine's reason when it refuses (an illegal move, a state it cannot read).
 */
export async function ask<T>(
  $: EngineInterface,
  request: { [key: string]: Json },
): Promise<T> {
  const wasm = await load($)
  const input = encoder.encode(JSON.stringify(request))

  // Each view is made after the call before it: a call may grow the memory,
  // which replaces `memory.buffer`.
  const sent = wasm.brbbit_alloc(input.length) >>> 0
  new Uint8Array(wasm.memory.buffer, sent, input.length).set(input)
  const received = wasm.brbbit_dispatch(sent, input.length) >>> 0
  wasm.brbbit_free(sent, input.length)

  const length = new DataView(wasm.memory.buffer).getUint32(received, true)
  const text = decoder.decode(new Uint8Array(wasm.memory.buffer, received + 4, length))
  wasm.brbbit_free(received, length + 4)

  const reply = JSON.parse(text) as Reply<T>
  if (!reply.ok) {
    throw new Error(reply.error)
  }

  return reply
}
