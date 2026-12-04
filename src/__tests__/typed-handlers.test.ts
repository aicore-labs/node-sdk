import { describe, expect, it } from 'vitest'
import { ErrorCodes, errorMessage } from '../errors.js'
import { defineHandlers } from '../handlers.js'
import type { Context, Handler } from '../types.js'
import { createTestServer, initializeFrame } from './harness.js'
import type { DemoExtensionSchema } from './typed-fixtures.js'

function buildHandlers(): Record<string, Handler> {
  return defineHandlers<DemoExtensionSchema>({
    echo: (ctx, params) => ({ value: `${ctx.method}:${params.value}` }),
    boom: () => {
      throw new Error('typed handler exploded')
    },
    'watch.add': (_ctx, params) => ({ id: params.url.length }),
  })
}

describe('defineHandlers runtime bridge', () => {
  it('keeps every declared method and serves the typed echo handler', async () => {
    const input = {
      echo: (_ctx: Context, params: { value: string }): { value: string } => ({
        value: params.value,
      }),
      boom: (_ctx: Context, _params: { reason: string }): null => null,
      'watch.add': (_ctx: Context, params: { url: string }): { id: number } => ({
        id: params.url.length,
      }),
    }
    const handlers = defineHandlers<DemoExtensionSchema>(input)
    expect(Object.keys(handlers).sort()).toEqual(Object.keys(input).sort())
    expect(handlers.echo).toBe(input.echo)
    expect(handlers.boom).toBe(input.boom)

    const server = createTestServer({ handlers: buildHandlers() })
    try {
      server.send(initializeFrame(1))
      server.send({ jsonrpc: '2.0', id: 'echo-1', method: 'echo', params: { value: 'hello' } })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        id: 'echo-1',
        result: { value: 'echo:hello' },
      })
    } finally {
      await server.close()
    }
  })

  it('still answers -32601 for methods outside the typed map', async () => {
    const server = createTestServer({ handlers: buildHandlers() })
    try {
      server.send(initializeFrame(1))
      server.send({ jsonrpc: '2.0', id: 'missing-1', method: 'missing' })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        id: 'missing-1',
        error: { code: ErrorCodes.MethodNotFound, message: errorMessage(ErrorCodes.MethodNotFound) },
      })
    } finally {
      await server.close()
    }
  })

  it('maps a throwing typed handler to -32603', async () => {
    const server = createTestServer({ handlers: buildHandlers() })
    try {
      server.send(initializeFrame(1))
      server.send({ jsonrpc: '2.0', id: 'boom-1', method: 'boom', params: { reason: 'bad input' } })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        id: 'boom-1',
        error: { code: ErrorCodes.InternalError, message: errorMessage(ErrorCodes.InternalError) },
      })
      expect(server.stderrText()).toContain('typed handler exploded')
    } finally {
      await server.close()
    }
  })

  it('exits 0 on $/shutdown', async () => {
    const server = createTestServer({ handlers: buildHandlers() })
    try {
      server.send(initializeFrame(1))
      server.send({ jsonrpc: '2.0', method: '$/shutdown' })
      await expect(server.waitForExit(5000)).resolves.toBe(0)
      expect(server.frames).toHaveLength(0)
    } finally {
      await server.close()
    }
  })
})
