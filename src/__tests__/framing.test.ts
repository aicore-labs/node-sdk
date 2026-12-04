import { describe, expect, it } from 'vitest'
import { ErrorCodes, JsonRpcError } from '../errors.js'
import { createFrameWriter, encodeFrame, NdjsonReader, type FrameError } from '../framing.js'
import { createTestServer } from './harness.js'

interface ReaderResult {
  frames: string[]
  fatal: FrameError[]
}

function read(chunks: Array<string | Buffer>, maxFrameBytes?: number): ReaderResult {
  const frames: string[] = []
  const fatal: FrameError[] = []
  const reader = new NdjsonReader({
    maxFrameBytes,
    onFrame: (frame: string) => {
      frames.push(frame)
    },
    onFatal: (error) => {
      fatal.push(error)
    },
  })
  for (const chunk of chunks) reader.push(chunk)
  reader.end()
  return { frames, fatal }
}

describe('NdjsonReader', () => {
  it('buffers a frame split across chunks', () => {
    const result = read(['{"jsonrpc":"2.0","id":2,', '"method":"echo","params":{}}\n'])
    expect(result.frames).toEqual(['{"jsonrpc":"2.0","id":2,"method":"echo","params":{}}'])
    expect(result.fatal).toHaveLength(0)
  })

  it('dispatches multiple frames from a single chunk', () => {
    const result = read(['{"jsonrpc":"2.0","id":1,"method":"echo"}\n{"jsonrpc":"2.0","method":"watch.changed"}\n'])
    expect(result.frames).toHaveLength(2)
    expect(JSON.parse(result.frames[1] as string)).toMatchObject({ method: 'watch.changed' })
  })

  it('dispatches a trailing frame terminated by eof instead of a newline', () => {
    const result = read(['{"jsonrpc":"2.0","id":4,"method":"echo"}'])
    expect(result.frames).toHaveLength(1)
  })

  it('ignores empty and whitespace-only lines', () => {
    const result = read(['\n \n\t\n{"jsonrpc":"2.0","id":5,"method":"echo"}\n\n'])
    expect(result.frames).toHaveLength(1)
  })

  it('strips CRLF line endings', () => {
    const result = read(['{"jsonrpc":"2.0","id":1,"method":"echo"}\r\n'])
    expect(() => JSON.parse(result.frames[0] as string)).not.toThrow()
  })

  it('reassembles a multibyte character split across byte chunks', () => {
    const frame = Buffer.from('{"jsonrpc":"2.0","id":3,"method":"echo","params":{"value":"中文"}}\n', 'utf8')
    const splitAt = frame.indexOf(Buffer.from('中', 'utf8')) + 1
    const result = read([frame.subarray(0, splitAt), frame.subarray(splitAt)])
    expect(result.frames).toHaveLength(1)
    expect(JSON.parse(result.frames[0] as string)).toMatchObject({ params: { value: '中文' } })
  })

  it('reports -32004 and stops reading when a frame exceeds maxFrameBytes', () => {
    const frames: string[] = []
    const fatal: FrameError[] = []
    const reader = new NdjsonReader({
      maxFrameBytes: 32,
      onFrame: (frame: string) => {
        frames.push(frame)
      },
      onFatal: (error) => {
        fatal.push(error)
      },
    })
    reader.push(Buffer.alloc(33, 0x61))
    reader.push('\n{"jsonrpc":"2.0","id":1,"method":"echo"}\n')

    expect(frames).toHaveLength(0)
    expect(fatal).toHaveLength(1)
    expect(fatal[0]?.code).toBe(ErrorCodes.ResourceLimit)
    expect(reader.stopped).toBe(true)
  })

  it('reports an oversized newline-terminated frame as fatal without dispatching it', () => {
    const result = read([`${'x'.repeat(40)}\n`], 32)
    expect(result.frames).toHaveLength(0)
    expect(result.fatal[0]?.code).toBe(ErrorCodes.ResourceLimit)
  })

  it('keeps reading after a malformed JSON line at the server boundary', async () => {
    const server = createTestServer()
    try {
      server.sendLine('{"jsonrpc":"2.0","id":6,"method":\n')
      server.send({ jsonrpc: '2.0', id: 'after-parse-error', method: 'echo', params: { value: 1 } })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        id: 'after-parse-error',
        result: { value: 1 },
      })
      expect(server.stderrText()).toContain('dropped frame')
    } finally {
      await server.close()
    }
  })

  it('closes the process link after an oversized frame', async () => {
    const server = createTestServer({ maxFrameBytes: 64 })
    try {
      server.sendLine('a'.repeat(65))
      await expect(server.waitForExit(2000)).resolves.toBe(1)
      expect(server.frames).toHaveLength(0)
      expect(server.stderrText()).toContain('resource limit')
    } finally {
      await server.close()
    }
  })
})

describe('encodeFrame', () => {
  it('serializes exactly one line per frame', () => {
    expect(encodeFrame({ jsonrpc: '2.0', id: 1, result: null })).toBe('{"jsonrpc":"2.0","id":1,"result":null}\n')
  })

  it('throws a JSON-RPC internal error for non-serializable frames', () => {
    expect(() => encodeFrame(undefined)).toThrow(JsonRpcError)
    try {
      encodeFrame(undefined)
    } catch (error) {
      expect((error as JsonRpcError).code).toBe(ErrorCodes.InternalError)
    }
  })

  it('writes one call per frame through the writer', () => {
    const lines: string[] = []
    const write = createFrameWriter((line: string) => {
      lines.push(line)
    })
    write({ id: 1 })
    write({ id: 2 })
    expect(lines).toEqual(['{"id":1}\n', '{"id":2}\n'])
  })
})
