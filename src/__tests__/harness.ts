import { PassThrough } from 'node:stream'
import { ErrorCodes, JsonRpcError } from '../errors.js'
import { encodeFrame } from '../framing.js'
import { serve } from '../server.js'
import type { ConsoleLike, Handler, ServeOptions, Server } from '../types.js'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

/** The four canonical handlers from `conformance/README.md`, registered like any other handler. */
export const canonicalHandlers: Record<string, Handler> = {
  echo: (_ctx, params) => {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      throw new JsonRpcError(ErrorCodes.InvalidParams)
    }
    return params
  },
  fail: () => {
    throw new JsonRpcError(ErrorCodes.InternalError)
  },
  slow: async (ctx) => {
    await waitForAbort(ctx.signal)
    return null
  },
  progress: (ctx) => {
    ctx.progress({ percent: 50, message: 'half way', stage: 'work' })
    return { ok: true }
  },
}

interface FrameWaiter {
  resolve(frame: unknown): void
  timer: NodeJS.Timeout
}

export interface TestServerOptions {
  handlers?: Record<string, Handler>
  maxConcurrent?: number
  maxFrameBytes?: number
  onInitialize?: ServeOptions['onInitialize']
  onShutdown?: ServeOptions['onShutdown']
  env?: Record<string, string | undefined>
  console?: ConsoleLike
}

export interface TestServer {
  readonly server: Server
  readonly input: PassThrough
  readonly output: PassThrough
  readonly stderr: PassThrough
  readonly frames: unknown[]
  send(frame: unknown): void
  sendLine(line: string): void
  nextFrame(timeoutMs?: number): Promise<unknown>
  expectSilence(ms: number): Promise<void>
  waitForExit(timeoutMs?: number): Promise<number>
  exitCode(): number | null
  stderrText(): string
  close(): Promise<void>
}

/** Build an `initialize` notification frame for tests. */
export function initializeFrame(protocol: number, version = '0.0.1', hostRequests?: string[]): unknown {
  return {
    jsonrpc: '2.0',
    method: 'initialize',
    params: {
      protocol,
      extension: { id: 'com.example.conformance', version },
      host: { name: 'Agent Studio' },
      ...(hostRequests === undefined ? {} : { capabilities: { hostRequests } }),
    },
  }
}

/** In-memory as-ext process used by the conformance and server tests. */
export function createTestServer(options: TestServerOptions = {}): TestServer {
  const input = new PassThrough()
  const output = new PassThrough()
  const stderr = new PassThrough()
  const frames: unknown[] = []
  const waiters: FrameWaiter[] = []
  let outBuffer = ''
  let errBuffer = ''
  let exitCode: number | null = null
  let resolveExit: (code: number) => void = () => {}
  const exitPromise = new Promise<number>((resolve) => {
    resolveExit = resolve
  })

  const pushFrame = (frame: unknown): void => {
    const waiter = waiters.shift()
    if (waiter) {
      clearTimeout(waiter.timer)
      waiter.resolve(frame)
      return
    }
    frames.push(frame)
  }

  output.on('data', (chunk: Buffer) => {
    outBuffer += chunk.toString('utf8')
    let newline = outBuffer.indexOf('\n')
    while (newline !== -1) {
      const line = outBuffer.slice(0, newline)
      outBuffer = outBuffer.slice(newline + 1)
      if (line.trim() !== '') {
        try {
          pushFrame(JSON.parse(line))
        } catch {
          pushFrame({ __corrupt: line })
        }
      }
      newline = outBuffer.indexOf('\n')
    }
  })
  stderr.on('data', (chunk: Buffer) => {
    errBuffer += chunk.toString('utf8')
  })

  const server = serve({
    handlers: options.handlers ?? canonicalHandlers,
    onInitialize: options.onInitialize,
    onShutdown: options.onShutdown,
    maxConcurrent: options.maxConcurrent,
    maxFrameBytes: options.maxFrameBytes,
    env: options.env ?? {},
    console: options.console,
    input,
    output,
    errorOutput: stderr,
    exit: (code: number) => {
      exitCode = code
      resolveExit(code)
    },
  })

  return {
    server,
    input,
    output,
    stderr,
    frames,
    send(frame: unknown): void {
      input.write(encodeFrame(frame))
    },
    sendLine(line: string): void {
      input.write(line)
    },
    nextFrame(timeoutMs = 2000): Promise<unknown> {
      if (frames.length > 0) {
        return Promise.resolve(frames.shift())
      }
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((waiter) => waiter.timer === timer)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error('timed out waiting for a protocol frame'))
        }, timeoutMs)
        waiters.push({
          timer,
          resolve: (frame: unknown) => {
            resolve(frame)
          },
        })
      })
    },
    async expectSilence(ms: number): Promise<void> {
      await sleep(ms)
      if (frames.length > 0) {
        throw new Error(`expected silence for ${ms}ms but received ${JSON.stringify(frames)}`)
      }
    },
    waitForExit(timeoutMs = 5000): Promise<number> {
      if (exitCode !== null) return Promise.resolve(exitCode)
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<number>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`process did not exit within ${timeoutMs}ms`))
        }, timeoutMs)
      })
      return Promise.race([exitPromise, timeout]).finally(() => {
        if (timer) clearTimeout(timer)
      })
    },
    exitCode(): number | null {
      return exitCode
    },
    stderrText(): string {
      return errBuffer
    },
    async close(): Promise<void> {
      await server.close()
      input.end()
      output.end()
      stderr.end()
    },
  }
}
