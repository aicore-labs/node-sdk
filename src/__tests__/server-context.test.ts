import { describe, expect, it } from 'vitest'
import { ErrorCodes } from '../errors.js'
import type { Handler } from '../types.js'
import { createTestServer, initializeFrame } from './harness.js'

function errorFrame(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

describe('context', () => {
  it('exposes the AGENT_STUDIO_* environment injected by the host', async () => {
    const handlers: Record<string, Handler> = { env: (ctx) => ctx.env }
    const server = createTestServer({
      handlers,
      env: {
        AGENT_STUDIO_EXTENSION_ID: 'com.example.test',
        AGENT_STUDIO_EXTENSION_ROOT: 'C:/ext',
        AGENT_STUDIO_EXTENSION_VERSION: '1.0.0',
        AGENT_STUDIO_EXTENSION_DATA: 'C:/data',
        AGENT_STUDIO_EXTENSION_TOKEN: 'token-123',
      },
    })
    try {
      server.send({ jsonrpc: '2.0', id: 1, method: 'env' })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        id: 1,
        result: {
          id: 'com.example.test',
          root: 'C:/ext',
          version: '1.0.0',
          data: 'C:/data',
          token: 'token-123',
        },
      })
    } finally {
      await server.close()
    }
  })

  it('reports service.ready as a notification without an id', async () => {
    const handlers: Record<string, Handler> = {
      serve: (ctx) => {
        ctx.reportService(54321, '/quotes')
        return 'reported'
      },
    }
    const server = createTestServer({ handlers })
    try {
      server.send({ jsonrpc: '2.0', id: 'service', method: 'serve' })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        method: 'service.ready',
        params: { port: 54321, path: '/quotes' },
      })
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 'service', result: 'reported' })
    } finally {
      await server.close()
    }
  })

  it('rejects an invalid service endpoint with -32602', async () => {
    const handlers: Record<string, Handler> = {
      badPort: (ctx) => {
        ctx.reportService(0)
        return null
      },
      badPath: (ctx) => {
        ctx.reportService(1234, 'quotes')
        return null
      },
    }
    const server = createTestServer({ handlers })
    try {
      server.send({ jsonrpc: '2.0', id: 'port', method: 'badPort' })
      expect(await server.nextFrame()).toEqual(
        errorFrame('port', ErrorCodes.InvalidParams, 'service port must be an integer between 1 and 65535'),
      )
      server.send({ jsonrpc: '2.0', id: 'path', method: 'badPath' })
      expect(await server.nextFrame()).toEqual(
        errorFrame('path', ErrorCodes.InvalidParams, 'service path must start with "/"'),
      )
    } finally {
      await server.close()
    }
  })
})

describe('stdout protection and outbound frames', () => {
  it('does not let console.log inside a handler corrupt the protocol stream', async () => {
    const originalLog = console.log
    const handlers: Record<string, Handler> = {
      chatty: () => {
        console.log('hello from handler')
        return { ok: true }
      },
    }
    const server = createTestServer({ handlers })
    try {
      server.send({ jsonrpc: '2.0', id: 1, method: 'chatty' })
      expect(await server.nextFrame()).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } })
      expect(server.frames).toHaveLength(0)
      expect(server.stderrText()).toContain('hello from handler')
    } finally {
      await server.close()
    }
    expect(console.log).toBe(originalLog)
  })

  it('never emits requests to the host', async () => {
    const server = createTestServer()
    const seen: Array<Record<string, unknown>> = []
    try {
      server.send(initializeFrame(1))
      server.send({ jsonrpc: '2.0', id: 1, method: 'echo', params: { value: 1 } })
      seen.push((await server.nextFrame()) as Record<string, unknown>)
      server.send({ jsonrpc: '2.0', id: 2, method: 'fail' })
      seen.push((await server.nextFrame()) as Record<string, unknown>)
      server.send({ jsonrpc: '2.0', id: 3, method: 'progress' })
      seen.push((await server.nextFrame()) as Record<string, unknown>)
      seen.push((await server.nextFrame()) as Record<string, unknown>)
      server.send({ jsonrpc: '2.0', id: 4, method: 'slow' })
      server.send({ jsonrpc: '2.0', method: '$/cancel', params: { id: 4 } })
      seen.push((await server.nextFrame()) as Record<string, unknown>)

      for (const frame of seen) {
        expect(frame.jsonrpc).toBe('2.0')
        if ('method' in frame) {
          expect(frame).not.toHaveProperty('id')
          expect(['$/progress', 'service.ready']).toContain(frame.method)
        } else {
          expect('result' in frame || 'error' in frame).toBe(true)
        }
      }
    } finally {
      await server.close()
    }
  })
})
