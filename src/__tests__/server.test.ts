import { describe, expect, it } from 'vitest'
import { ErrorCodes } from '../errors.js'
import { encodeFrame } from '../framing.js'
import type { Handler, InitializeInfo } from '../types.js'
import { canonicalHandlers, createTestServer, initializeFrame } from './harness.js'

function errorFrame(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

describe('serve lifecycle', () => {
  it('treats initialize as a notification and exposes the parsed info to onInitialize', async () => {
    const infos: InitializeInfo[] = []
    const server = createTestServer({
      onInitialize: (info) => {
        infos.push(info)
      },
    })
    try {
      server.send(initializeFrame(1))
      await server.expectSilence(30)
      server.send({ jsonrpc: '2.0', id: 'i1', method: 'echo', params: { ready: true } })
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 'i1', result: { ready: true } })
      expect(infos).toHaveLength(1)
      expect(infos[0]?.protocol).toBe(1)
      expect(infos[0]?.extension).toEqual({ id: 'com.example.conformance', version: '0.0.1' })
      expect(infos[0]?.host).toEqual({ name: 'Agent Studio' })
    } finally {
      await server.close()
    }
  })

  it('keeps a second initialize idempotent and only updates state', async () => {
    let calls = 0
    const handlers: Record<string, Handler> = {
      identity: (ctx) => ({ extension: ctx.extension, host: ctx.host }),
    }
    const server = createTestServer({
      handlers,
      onInitialize: () => {
        calls += 1
      },
    })
    try {
      server.send(initializeFrame(1, '1.0.0'))
      await server.expectSilence(20)
      server.send(initializeFrame(1, '2.0.0'))
      await server.expectSilence(20)
      expect(calls).toBe(1)

      server.send({ jsonrpc: '2.0', id: 'after-reinit', method: 'identity' })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        id: 'after-reinit',
        result: {
          extension: { id: 'com.example.conformance', version: '2.0.0' },
          host: { name: 'Agent Studio' },
        },
      })
    } finally {
      await server.close()
    }
  })

  it('exits 1 with a stderr explanation for an unsupported protocol', async () => {
    const server = createTestServer()
    try {
      server.send(initializeFrame(2))
      await expect(server.waitForExit(2000)).resolves.toBe(1)
      expect(server.frames).toHaveLength(0)
      expect(server.stderrText()).toContain('unsupported as-ext protocol 2')
    } finally {
      await server.close()
    }
  })

  it('exits 0 on $/shutdown, runs onShutdown and refuses later requests', async () => {
    let shutdowns = 0
    const server = createTestServer({
      onShutdown: () => {
        shutdowns += 1
      },
    })
    try {
      server.send({ jsonrpc: '2.0', method: '$/shutdown' })
      await expect(server.waitForExit(5000)).resolves.toBe(0)
      expect(shutdowns).toBe(1)
      expect(server.frames).toHaveLength(0)

      server.send({ jsonrpc: '2.0', id: 'late', method: 'echo', params: { value: 1 } })
      await server.expectSilence(30)
    } finally {
      await server.close()
    }
  })

  it('waits for in-flight work before exiting on $/shutdown', async () => {
    const order: string[] = []
    const handlers: Record<string, Handler> = {
      delayed: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
        order.push('handler')
        return { done: true }
      },
    }
    const server = createTestServer({
      handlers,
      onShutdown: () => {
        order.push('shutdown')
      },
    })
    try {
      server.send({ jsonrpc: '2.0', id: 'inflight', method: 'delayed' })
      server.send({ jsonrpc: '2.0', method: '$/shutdown' })
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 'inflight', result: { done: true } })
      await expect(server.waitForExit(5000)).resolves.toBe(0)
      expect(order).toEqual(['handler', 'shutdown'])
    } finally {
      await server.close()
    }
  })

  it('answers -32003 instead of accepting new work while shutting down', async () => {
    const handlers: Record<string, Handler> = {
      delayed: async () => {
        await new Promise((resolve) => setTimeout(resolve, 50))
        return 'done'
      },
    }
    const server = createTestServer({ handlers })
    try {
      server.send({ jsonrpc: '2.0', id: 1, method: 'delayed' })
      server.send({ jsonrpc: '2.0', method: '$/shutdown' })
      server.send({ jsonrpc: '2.0', id: 2, method: 'delayed' })
      expect(await server.nextFrame()).toEqual(errorFrame(2, ErrorCodes.ProcessUnavailable, 'process unavailable'))
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 1, result: 'done' })
      await expect(server.waitForExit(5000)).resolves.toBe(0)
    } finally {
      await server.close()
    }
  })
})

describe('request dispatch', () => {
  it('answers -32601 for an unknown method', async () => {
    const server = createTestServer()
    try {
      server.send({ jsonrpc: '2.0', id: 's2', method: 'missing.method', params: {} })
      expect(await server.nextFrame()).toEqual(
        errorFrame('s2', ErrorCodes.MethodNotFound, 'method not found or unauthorized'),
      )
    } finally {
      await server.close()
    }
  })

  it('answers -32602 for canonical echo with array params', async () => {
    const server = createTestServer()
    try {
      server.send({ jsonrpc: '2.0', id: 's3', method: 'echo', params: [] })
      expect(await server.nextFrame()).toEqual(errorFrame('s3', ErrorCodes.InvalidParams, 'invalid params'))
    } finally {
      await server.close()
    }
  })

  it('answers -32602 when params is a JSON scalar', async () => {
    const server = createTestServer()
    try {
      server.send({ jsonrpc: '2.0', id: 'scalar', method: 'echo', params: 'nope' })
      expect(await server.nextFrame()).toEqual(errorFrame('scalar', ErrorCodes.InvalidParams, 'invalid params'))
    } finally {
      await server.close()
    }
  })

  it('answers -32603 for the canonical fail handler and logs causes of non-JSON-RPC errors', async () => {
    const handlers: Record<string, Handler> = {
      ...canonicalHandlers,
      broken: () => {
        throw new Error('boom')
      },
    }
    const server = createTestServer({ handlers })
    try {
      server.send({ jsonrpc: '2.0', id: 'fail-jsonrpc', method: 'fail', params: { reason: 'boom' } })
      expect(await server.nextFrame()).toEqual(errorFrame('fail-jsonrpc', ErrorCodes.InternalError, 'internal error'))

      server.send({ jsonrpc: '2.0', id: 'fail-generic', method: 'broken' })
      expect(await server.nextFrame()).toEqual(errorFrame('fail-generic', ErrorCodes.InternalError, 'internal error'))
      expect(server.stderrText()).toContain('boom')
    } finally {
      await server.close()
    }
  })

  it('rejects a duplicate in-flight request id with -32600', async () => {
    const server = createTestServer()
    try {
      server.send({ jsonrpc: '2.0', id: 7, method: 'slow', params: {} })
      server.send({ jsonrpc: '2.0', id: 7, method: 'slow', params: {} })
      expect(await server.nextFrame()).toEqual(errorFrame(7, ErrorCodes.InvalidRequest, 'duplicate request id'))
      server.send({ jsonrpc: '2.0', method: '$/cancel', params: { id: 7 } })
      expect(await server.nextFrame()).toEqual(errorFrame(7, ErrorCodes.Cancelled, 'cancelled'))
    } finally {
      await server.close()
    }
  })

  it('rejects extra concurrent calls with -32004 once maxConcurrent is saturated', async () => {
    const server = createTestServer({ maxConcurrent: 1 })
    try {
      server.send({ jsonrpc: '2.0', id: 'a', method: 'slow', params: {} })
      server.send({ jsonrpc: '2.0', id: 'b', method: 'slow', params: {} })
      expect(await server.nextFrame()).toEqual(errorFrame('b', ErrorCodes.ResourceLimit, 'resource limit'))

      server.send({ jsonrpc: '2.0', method: '$/cancel', params: { id: 'a' } })
      expect(await server.nextFrame()).toEqual(errorFrame('a', ErrorCodes.Cancelled, 'cancelled'))
    } finally {
      await server.close()
    }
  })

  it('maps a result of undefined to null', async () => {
    const handlers: Record<string, Handler> = { nothing: () => undefined }
    const server = createTestServer({ handlers })
    try {
      server.send({ jsonrpc: '2.0', id: 1, method: 'nothing' })
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 1, result: null })
    } finally {
      await server.close()
    }
  })
})

describe('cancellation and progress', () => {
  it('treats $/cancel for an unknown id as a no-op', async () => {
    const server = createTestServer()
    try {
      server.send({ jsonrpc: '2.0', method: '$/cancel', params: { id: 'never-issued' } })
      await server.expectSilence(30)
      server.send({ jsonrpc: '2.0', id: 's7', method: 'echo', params: { value: 1 } })
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 's7', result: { value: 1 } })
    } finally {
      await server.close()
    }
  })

  it('answers -32002 immediately when a slow call is cancelled by numeric id', async () => {
    const server = createTestServer()
    try {
      server.send({ jsonrpc: '2.0', id: 12, method: 'slow', params: {} })
      await server.expectSilence(50)
      server.send({ jsonrpc: '2.0', method: '$/cancel', params: { id: 12 } })
      expect(await server.nextFrame()).toEqual(errorFrame(12, ErrorCodes.Cancelled, 'cancelled'))
    } finally {
      await server.close()
    }
  })

  it('emits exactly one $/progress notification before the result', async () => {
    const server = createTestServer()
    try {
      server.send({ jsonrpc: '2.0', id: 's5', method: 'progress', params: { steps: 1 } })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        method: '$/progress',
        params: { id: 's5', percent: 50, message: 'half way', stage: 'work' },
      })
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 's5', result: { ok: true } })
      await server.expectSilence(30)
    } finally {
      await server.close()
    }
  })

  it('rejects an out-of-range progress percent with -32602', async () => {
    const handlers: Record<string, Handler> = {
      badProgress: (ctx) => {
        ctx.progress({ percent: 150 })
        return null
      },
    }
    const server = createTestServer({ handlers })
    try {
      server.send({ jsonrpc: '2.0', id: 'p1', method: 'badProgress' })
      expect(await server.nextFrame()).toEqual(
        errorFrame('p1', ErrorCodes.InvalidParams, 'progress percent must be a number between 0 and 100'),
      )
    } finally {
      await server.close()
    }
  })

  it('settles synchronous handlers in request order within one chunk', async () => {
    const server = createTestServer()
    try {
      server.input.write(
        encodeFrame({ jsonrpc: '2.0', id: 1, method: 'echo', params: { value: 1 } }) +
          encodeFrame({ jsonrpc: '2.0', id: 2, method: 'progress' }),
      )
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 1, result: { value: 1 } })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        method: '$/progress',
        params: { id: '2', percent: 50, message: 'half way', stage: 'work' },
      })
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 2, result: { ok: true } })
    } finally {
      await server.close()
    }
  })
})
