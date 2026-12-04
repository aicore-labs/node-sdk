import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ErrorCodes, ErrorMessages, errorMessage } from '../errors.js'
import { DEFAULT_MAX_FRAME_BYTES, NdjsonReader } from '../framing.js'
import { decodeFrame } from '../protocol.js'
import { canonicalHandlers, createTestServer } from './harness.js'

const protocolDir = new URL('../../protocol/', import.meta.url)

function readProtocolJson<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, protocolDir), 'utf8')) as T
}

interface FrameOutcome {
  kind: string
  id?: unknown
  method?: string
  error?: { code: number; message?: string }
}

interface FrameCase {
  name: string
  severity: 'must' | 'should'
  bytes?: number
  stream: string[]
  expect: { frames: number; outcomes: FrameOutcome[] }
}

interface FramesFile {
  protocol: number
  transport: string
  cases: FrameCase[]
}

interface SemanticsStep {
  send?: unknown
  expect?: unknown
  expectSilence?: { ms: number }
  expectExit?: { code: number; withinMs: number }
}

interface SemanticsFile {
  protocol: number
  transport: string
  handlers: { name: string }[]
  scenarios: { name: string; steps: SemanticsStep[] }[]
}

interface MethodsFile {
  protocol: number
  errors: Record<string, string>
  limits: { frameBytes: number }
}

const frames = readProtocolJson<FramesFile>('conformance/frames.json')
const semantics = readProtocolJson<SemanticsFile>('conformance/semantics.json')
const methods = readProtocolJson<MethodsFile>('methods.json')

function classify(line: string): FrameOutcome {
  const frame = decodeFrame(line)
  switch (frame.kind) {
    case 'request':
      if (frame.method.startsWith('host/')) {
        return { kind: 'host-rejects-request', id: frame.id, error: { code: ErrorCodes.MethodNotFound } }
      }
      return { kind: 'request', id: frame.id, method: frame.method }
    case 'notification':
      return { kind: 'notification', method: frame.method }
    case 'response': {
      const code = frame.error?.code
      return { kind: 'response', id: frame.id, ...(code === undefined ? {} : { error: { code } }) }
    }
    case 'invalid':
      return { kind: 'reject', error: { code: frame.code, message: errorMessage(frame.code) } }
  }
}

function runFrameCase(testCase: FrameCase): { outcomes: FrameOutcome[]; fatal: FrameOutcome | null } {
  const outcomes: FrameOutcome[] = []
  let fatal: FrameOutcome | null = null
  const reader = new NdjsonReader({
    onFrame: (line: string) => {
      outcomes.push(classify(line))
    },
    onFatal: (error) => {
      fatal = { kind: 'fatal', error: { code: error.code, message: error.message } }
    },
  })

  if (testCase.bytes !== undefined && testCase.bytes > 0) {
    let remaining = testCase.bytes
    while (remaining > 0) {
      const size = Math.min(remaining, 64 * 1024)
      reader.push(Buffer.alloc(size, 0x61))
      remaining -= size
    }
  } else {
    for (const chunk of testCase.stream) reader.push(chunk)
  }
  reader.end()
  return { outcomes, fatal }
}

function assertOutcome(actual: FrameOutcome, expected: FrameOutcome): void {
  expect(actual.kind).toBe(expected.kind)
  if ('id' in expected) expect(actual.id).toEqual(expected.id)
  if (expected.method !== undefined) expect(actual.method).toBe(expected.method)
  if (expected.error !== undefined) {
    expect(actual.error?.code).toBe(expected.error.code)
    if (expected.error.message !== undefined) expect(actual.error?.message).toBe(expected.error.message)
  }
}

describe('as-ext v1 conformance: frames', () => {
  it('declares protocol 1 over ndjson and the frozen frame limit', () => {
    expect(frames.protocol).toBe(methods.protocol)
    expect(frames.transport).toBe('ndjson')
    expect(DEFAULT_MAX_FRAME_BYTES).toBe(methods.limits.frameBytes)
    expect(frames.cases.length).toBeGreaterThan(0)
  })

  for (const testCase of frames.cases) {
    it(`frames (${testCase.severity}): ${testCase.name}`, () => {
      const { outcomes, fatal } = runFrameCase(testCase)
      const expected = testCase.expect.outcomes
      expect(outcomes.length).toBe(testCase.expect.frames)

      const expectedFatal = expected.find((outcome) => outcome.kind === 'fatal')
      if (expectedFatal) {
        expect(fatal).not.toBeNull()
        assertOutcome(fatal as FrameOutcome, expectedFatal)
        return
      }
      expect(fatal).toBeNull()
      expect(outcomes.length).toBe(expected.length)
      outcomes.forEach((outcome, index) => {
        const wanted = expected[index]
        if (!wanted) throw new Error(`unexpected extra outcome ${JSON.stringify(outcome)}`)
        assertOutcome(outcome, wanted)
      })
    })
  }
})

describe('as-ext v1 conformance: error codes match methods.json', () => {
  for (const [code, text] of Object.entries(methods.errors)) {
    it(`error ${code} is "${text}"`, () => {
      expect(errorMessage(Number(code))).toBe(text)
      expect(ErrorMessages[Number(code)]).toBe(text)
    })
  }
})

describe('as-ext v1 conformance: semantics', () => {
  it('declares the canonical handlers', () => {
    const names = semantics.handlers.map((handler) => handler.name)
    for (const name of ['echo', 'fail', 'slow', 'progress']) {
      expect(names).toContain(name)
      expect(canonicalHandlers[name]).toBeTypeOf('function')
    }
    expect(semantics.protocol).toBe(methods.protocol)
    expect(semantics.transport).toBe('ndjson')
  })

  for (const scenario of semantics.scenarios) {
    it(`semantics: ${scenario.name}`, async () => {
      const server = createTestServer()
      try {
        for (const step of scenario.steps) {
          if (step.send !== undefined) {
            server.send(step.send)
            continue
          }
          if (step.expect !== undefined) {
            const frame = await server.nextFrame()
            expect(frame).toEqual(step.expect)
            continue
          }
          if (step.expectSilence) {
            await server.expectSilence(step.expectSilence.ms)
            continue
          }
          if (step.expectExit) {
            const code = await server.waitForExit(step.expectExit.withinMs)
            expect(code).toBe(step.expectExit.code)
            continue
          }
          throw new Error(`unsupported conformance step ${JSON.stringify(step)}`)
        }
      } finally {
        await server.close()
      }
    })
  }
})
