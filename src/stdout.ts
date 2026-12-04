import { format } from 'node:util'
import type { ConsoleLike } from './types.js'

export interface WriteSink {
  write(chunk: string | Uint8Array): unknown
}

export interface StdoutGuardOptions {
  /** The stream protocol frames are written to (usually `process.stdout`). */
  stdout: WriteSink
  /** Where stray writes and redirected console output go (usually `process.stderr`). */
  stderr: WriteSink
  /** Console object to redirect; defaults to the global console. */
  console?: ConsoleLike
}

export interface StdoutGuard {
  /** Write one already-encoded protocol line through the captured original writer. */
  writeProtocol(line: string): void
  /** Restore the captured stdout/console functions. Idempotent. */
  restore(): void
}

const WARNING =
  'agentstudio: process stdout is reserved for as-ext protocol frames; stray writes are redirected to stderr\n'

/**
 * Protect the protocol stream:
 *
 * - captures `stdout.write` and replaces it with a redirect to `stderr` plus a one-time warning,
 * - redirects `console.log`, `console.info` and `console.debug` to `stderr`.
 *
 * `console.error` and `console.warn` already target stderr and stay untouched.
 */
export function createStdoutGuard(options: StdoutGuardOptions): StdoutGuard {
  const { stdout, stderr } = options
  const originalWrite = stdout.write.bind(stdout)
  const consoleObject = options.console ?? (globalThis.console as ConsoleLike)
  const originalConsole = {
    log: consoleObject.log,
    info: consoleObject.info,
    debug: consoleObject.debug,
  }
  let warned = false
  let restored = false

  const redirectStdout = (chunk: string | Uint8Array): boolean => {
    if (!warned) {
      warned = true
      stderr.write(WARNING)
    }
    stderr.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    return true
  }

  const redirectConsole = (...args: unknown[]): void => {
    stderr.write(`${format(...args)}\n`)
  }

  stdout.write = redirectStdout
  consoleObject.log = redirectConsole
  consoleObject.info = redirectConsole
  consoleObject.debug = redirectConsole

  return {
    writeProtocol(line: string): void {
      originalWrite(line)
    },
    restore(): void {
      if (restored) return
      restored = true
      if (stdout.write === redirectStdout) stdout.write = originalWrite
      if (consoleObject.log === redirectConsole) consoleObject.log = originalConsole.log
      if (consoleObject.info === redirectConsole) consoleObject.info = originalConsole.info
      if (consoleObject.debug === redirectConsole) consoleObject.debug = originalConsole.debug
    },
  }
}
