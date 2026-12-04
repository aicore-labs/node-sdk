# @aicore-labs/node-sdk

Node.js implementation of the **as-ext v1** process SDK. It speaks JSON-RPC 2.0 over
stdio using NDJSON framing (`protocol/as-ext-v1.md`), so an Agent Studio host can
spawn your process and call the bridge methods declared in the extension manifest.

- ESM only, Node.js 20+, no runtime dependencies.
- Protocol frames are the only content allowed on `stdout`.
- Implements `initialize`, `$/shutdown`, `$/cancel`, `$/progress` and `service.ready`.
- Host requests are opt-in: `initialize.params.capabilities.hostRequests` lists the
  allowed methods (V1: `host/llm.models`, `host/llm.chat`); `ctx.request`,
  `ctx.llmModels` and `ctx.llmChat` use that allow-list.
- Passes the vectors in `protocol/conformance/`.

## Usage

```ts
import { serve } from '@aicore-labs/node-sdk'

const server = serve({
  handlers: {
    'quotes.fetch': async (ctx, params) => {
      ctx.progress({ percent: 20, message: 'connecting', stage: 'fetch' })
      const symbol = (params as { symbol?: string }).symbol ?? '600519'
      return { symbol, price: 42 }
    },
  },
  onInitialize: (info) => {
    console.error(`initialized protocol ${info.protocol} for ${info.extension?.id}`)
  },
  onShutdown: async () => {
    // flush what you must, then return; the SDK exits with code 0
  },
})

// Optional: the server starts reading immediately; `ready` resolves on the next tick.
await server.ready
```

`serve()` returns `{ ready, close }`. Call `close()` only if you want to stop the server
without exiting the process (for example in tests). A host-initiated `$/shutdown` exits
the process with code 0 after in-flight calls settle (5 s budget).

## Handlers and context

Every bridge method is a plain entry in `options.handlers`; the SDK does not special-case
`echo`, `fail`, `slow` or `progress` (the conformance suite registers those in tests).

```ts
type Handler = (ctx: Context, params: unknown) => unknown | Promise<unknown>
```

| Context member | Meaning |
| --- | --- |
| `id` | JSON-RPC id of the request (string or number); safe for `$/progress`. |
| `method` | Method name being executed. |
| `signal` | `AbortSignal` aborted on `$/cancel` (and on shutdown/close). |
| `progress({ percent, message, stage })` | Emits one `$/progress` notification for this id. Dropped after the call settles. |
| `reportService(port, path?)` | Emits `service.ready` with the loopback port you bound; `path` must start with `/`. |
| `extension` / `host` | Parsed `initialize` info, `null` before the first `initialize`. |
| `env` | `AGENT_STUDIO_EXTENSION_ID` / `ROOT` / `VERSION` / `DATA` / `TOKEN`. |

Throwing `JsonRpcError` from a handler produces that error response; any other throw is
reported as `-32603` (`internal error`) and logged to stderr. Returning `undefined`
produces `result: null`.

Cancellation: the SDK answers `-32002` for a cancelled id as soon as `$/cancel` arrives.
Your handler keeps the abort signal; late results are discarded.

Concurrency: at most `maxConcurrent` (default 4) requests run at once. Extra calls fail
immediately with `-32004`.

## Typed handlers

Generate the schema types from `manifest.json`, then use `defineHandlers` to get
compile-time checked params and results for every bridge method:

```sh
agentstudio-ext types . --lang ts --out src/extension-types.ts
```

```ts
import { defineHandlers, serve } from '@aicore-labs/node-sdk'
import type { ExtensionSchema } from './extension-types.js'

serve({
  handlers: defineHandlers<ExtensionSchema>({
    'quotes.fetch': async (ctx, params) => {
      ctx.progress({ percent: 20, message: 'connecting', stage: 'fetch' })
      return { symbol: params.symbol, price: 42 }
    },
  }),
})
```

`defineHandlers<ExtensionSchema>({ ... })` is a type-level bridge only: it returns the
same `Record<string, Handler>` map and validates nothing at runtime. Params arrive
exactly as the host sent them, so validate them yourself (for example with zod) and
throw `JsonRpcError(ErrorCodes.InvalidParams)` on bad input. Handlers keep the usual
`(ctx, params)` order. `serve<ExtensionSchema>({ handlers: { ... } })` accepts a typed
map directly and skips the intermediate copy.

## stdout rules

`stdout` is the protocol channel. Anything else written there corrupts the stream:

- `console.log`, `console.info` and `console.debug` are redirected to `stderr` while the
  server runs; `console.error` and `console.warn` are naturally safe.
- `process.stdout.write` is captured and replaced with a redirect to `stderr` plus a
  one-time warning. Protocol frames use the captured original writer, so they are never
  redirected.
- Restoring the original writers happens on `close()` and on process exit triggered by
  the SDK.

## Environment variables

The host injects these on every process start (as-ext-v1 §9) and they are exposed on
`ctx.env`:

| Variable | Value |
| --- | --- |
| `AGENT_STUDIO_EXTENSION_ID` | extension id |
| `AGENT_STUDIO_EXTENSION_ROOT` | absolute package directory of the active version |
| `AGENT_STUDIO_EXTENSION_VERSION` | active version string |
| `AGENT_STUDIO_EXTENSION_DATA` | per-extension data directory, when configured |
| `AGENT_STUDIO_EXTENSION_TOKEN` | per-launch loopback service token |

Use the token as an `Authorization` header or WebSocket subprotocol; never put it in a
URL and never log it.

## `service.ready`

If the manifest declares a loopback service, bind it on `127.0.0.1` and report the port:

```ts
const port = server.address()?.port
ctx.reportService(port, '/quotes')
```

The host builds `http://127.0.0.1:<port><path>` (or `ws://` for `transport=websocket`) and
ignores any host you supply. A malformed port/path throws `-32602`; the host moves a
malformed final `service.ready` to the extension `error` state.

## Testing

`serve` accepts injected `input`, `output`, `errorOutput`, `exit` and `env`, plus an
optional `console` object, so the whole server can run in memory:

```ts
import { PassThrough } from 'node:stream'
import { serve } from '@aicore-labs/node-sdk'

const input = new PassThrough()
const output = new PassThrough()
const server = serve({
  handlers: { echo: (_ctx, params) => params },
  input,
  output,
  errorOutput: new PassThrough(),
  exit: (code) => {
    /* record instead of exiting */
  },
})

input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'echo', params: { ok: true } })}\n`)
```

Advice:

- Register the four canonical handlers (`echo`, `fail`, `slow`, `progress`) with the
  behaviours from `protocol/conformance/README.md` and run `frames.json` and
  `semantics.json` before shipping.
- Test the negative paths too: malformed JSON (`-32700`/`-32600`), oversized frames
  (`-32004`, fatal), unknown methods (`-32601`), invalid params (`-32602`), cancellation
  (`-32002`) and `maxConcurrent` saturation (`-32004`).
- Assert `console.log` in a handler never adds a second line to the protocol stream.

Run the suite with `npm.cmd test`, build with `npm.cmd run build`, typecheck with
`npm.cmd run typecheck`.
