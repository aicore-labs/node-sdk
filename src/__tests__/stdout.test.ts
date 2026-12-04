import { describe, expect, it } from 'vitest'
import { createStdoutGuard, type WriteSink } from '../stdout.js'
import type { ConsoleLike } from '../types.js'

class MemorySink implements WriteSink {
  readonly chunks: string[] = []

  write(chunk: string | Uint8Array): unknown {
    this.chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    return true
  }

  text(): string {
    return this.chunks.join('')
  }
}

function consoleOn(sink: WriteSink): ConsoleLike & { error(...args: unknown[]): void } {
  const write = (...args: unknown[]): void => {
    sink.write(`${args.map(String).join(' ')}\n`)
  }
  return { log: write, info: write, debug: write, error: write }
}

describe('createStdoutGuard', () => {
  it('keeps protocol frames intact while redirecting stray writes and console.log to stderr', () => {
    const stdout = new MemorySink()
    const stderr = new MemorySink()
    const fakeConsole = consoleOn(stdout)
    const guard = createStdoutGuard({ stdout, stderr, console: fakeConsole })

    guard.writeProtocol('{"jsonrpc":"2.0","id":1,"result":null}\n')
    stdout.write('oops\n')
    fakeConsole.log('hello', 42)

    expect(stdout.text()).toBe('{"jsonrpc":"2.0","id":1,"result":null}\n')
    expect(stderr.text()).toContain('reserved for as-ext protocol frames')
    expect(stderr.text()).toContain('oops')
    expect(stderr.text()).toContain('hello 42')
    guard.restore()
  })

  it('warns only once about stray stdout writes', () => {
    const stdout = new MemorySink()
    const stderr = new MemorySink()
    const guard = createStdoutGuard({ stdout, stderr, console: consoleOn(stdout) })

    stdout.write('first\n')
    stdout.write('second\n')
    const warnings = stderr.text().split('reserved for as-ext protocol frames').length - 1
    expect(warnings).toBe(1)
    expect(stderr.text()).toContain('second')
    guard.restore()
  })

  it('restores the original writers and tolerates repeated restore calls', () => {
    const stdout = new MemorySink()
    const stderr = new MemorySink()
    const fakeConsole = consoleOn(stdout)
    const originalLog = fakeConsole.log
    const guard = createStdoutGuard({ stdout, stderr, console: fakeConsole })

    guard.restore()
    guard.restore()
    expect(fakeConsole.log).toBe(originalLog)
    fakeConsole.log('after restore')
    expect(stdout.text()).toContain('after restore')
  })

  it('leaves console.error untouched', () => {
    const stdout = new MemorySink()
    const stderr = new MemorySink()
    const fakeConsole = consoleOn(stdout)
    const errors = new MemorySink()
    fakeConsole.error = (...args: unknown[]) => {
      errors.write(`${args.map(String).join(' ')}\n`)
    }
    const guard = createStdoutGuard({ stdout, stderr, console: fakeConsole })

    fakeConsole.error('real error')
    expect(errors.text()).toContain('real error')
    expect(stderr.text()).not.toContain('real error')
    guard.restore()
  })
})
