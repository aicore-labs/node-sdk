import { encodeFrame, DEFAULT_MAX_FRAME_BYTES, NdjsonReader } from './framing.js'
import { createDispatcher, SERVICE_READY_METHOD } from './protocol.js'
import { createStdoutGuard } from './stdout.js'
import type { TypedServeOptions } from './handlers.js'
import type { SchemaShape } from './schema.js'
import type { ExtensionEnv, ServeOptions, Server } from './types.js'
import type { Readable, Writable } from 'node:stream'

/** as-ext-v1 default `maxConcurrent` for the process bridge. */
export const DEFAULT_MAX_CONCURRENT = 4

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function readEnv(source: Record<string, string | undefined>): ExtensionEnv {
  return {
    id: source.AGENT_STUDIO_EXTENSION_ID,
    root: source.AGENT_STUDIO_EXTENSION_ROOT,
    version: source.AGENT_STUDIO_EXTENSION_VERSION,
    data: source.AGENT_STUDIO_EXTENSION_DATA,
    token: source.AGENT_STUDIO_EXTENSION_TOKEN,
  }
}

/**
 * Start an as-ext v1 process server on stdio NDJSON.
 *
 * `serve` captures the protocol writer before installing the stdout guard, so a stray
 * `console.log` or `process.stdout.write` is redirected to stderr and can never corrupt
 * the JSON-RPC stream.
 */
export function serve<S extends SchemaShape>(options: TypedServeOptions<S>): Server
export function serve(options: ServeOptions): Server
export function serve(options: ServeOptions | TypedServeOptions<SchemaShape>): Server {
  const input: Readable = options.input ?? process.stdin
  const output: Writable = options.output ?? process.stdout
  const errorOutput: Writable = options.errorOutput ?? process.stderr
  const exitFn = options.exit ?? ((code: number): void => process.exit(code))
  const env = readEnv(options.env ?? process.env)

  const log = (line: string): void => {
    errorOutput.write(line.endsWith('\n') ? line : `${line}\n`)
  }

  const guard = createStdoutGuard({
    stdout: output,
    stderr: {
      write(chunk: string | Uint8Array): unknown {
        return errorOutput.write(chunk)
      },
    },
    console: options.console,
  })

  let closed = false
  let exited = false
  let resolveClosed: () => void = () => {}
  const closedPromise = new Promise<void>((resolve) => {
    resolveClosed = resolve
  })

  const dispatcher = createDispatcher({
    handlers: options.handlers,
    send: (frame: unknown) => {
      guard.writeProtocol(encodeFrame(frame))
    },
    log,
    onInitialize: options.onInitialize,
    onShutdown: options.onShutdown,
    exit: (code: number) => finish(code),
    maxConcurrent: options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT,
    env,
  })

  const reader = new NdjsonReader({
    maxFrameBytes: options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES,
    onFrame: (line: string) => {
      dispatcher.handleFrame(line)
    },
    onFatal: (error) => {
      log(`agentstudio: fatal (${error.code} ${error.message}): ${error.detail ?? error.message}; closing process link`)
      finish(1)
    },
  })

  const onData = (chunk: Buffer | string): void => {
    reader.push(chunk)
  }
  const onEnd = (): void => {
    reader.end()
  }
  const onInputError = (error: Error): void => {
    log(`agentstudio: stdin error: ${describeError(error)}`)
  }

  function stopReading(): void {
    input.removeListener('data', onData)
    input.removeListener('end', onEnd)
    input.removeListener('error', onInputError)
  }

  function finish(code: number): void {
    if (exited) return
    exited = true
    stopReading()
    dispatcher.abortAll()
    guard.restore()
    resolveClosed()
    try {
      exitFn(code)
    } catch (error) {
      log(`agentstudio: exit handler failed: ${describeError(error)}`)
    }
  }

  input.on('data', onData)
  input.on('end', onEnd)
  input.on('error', onInputError)

  const close = async (): Promise<void> => {
    if (closed || exited) {
      closed = true
      resolveClosed()
      return closedPromise
    }
    closed = true
    stopReading()
    dispatcher.abortAll()
    guard.restore()
    resolveClosed()
    return closedPromise
  }

  return {
    ready: Promise.resolve(),
    close,
    notify: (method: string, params?: unknown): void => {
      dispatcher.notify(method, params)
    },
    reportService: (port: number, path?: string): void => {
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new RangeError(`reportService: port must be an integer in 1-65535, got ${String(port)}`)
      }
      if (path !== undefined && (typeof path !== 'string' || !path.startsWith('/'))) {
        throw new TypeError('reportService: path must be an absolute path starting with /')
      }
      dispatcher.notify(SERVICE_READY_METHOD, {
        port,
        ...(path === undefined ? {} : { path }),
      })
    },
    request: (method: string, params?: unknown, timeoutMs?: number): Promise<unknown> =>
      dispatcher.request(method, params, timeoutMs),
    llmModels: (timeoutMs?: number) => dispatcher.llmModels(timeoutMs),
    llmChat: (request, timeoutMs?: number) => dispatcher.llmChat(request, timeoutMs),
  }
}
