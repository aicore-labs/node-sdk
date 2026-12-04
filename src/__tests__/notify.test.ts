import { describe, expect, it } from 'vitest'

import { createTestServer } from './harness.js'

describe('server notifications', () => {
  it('emits bridge events and service.ready from the server itself', async () => {
    const server = createTestServer()
    try {
      server.server.notify('watch.changed', { symbol: '600519' })
      server.server.reportService(54321, '/quotes')

      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        method: 'watch.changed',
        params: { symbol: '600519' },
      })
      expect(await server.nextFrame()).toEqual({
        jsonrpc: '2.0',
        method: 'service.ready',
        params: { port: 54321, path: '/quotes' },
      })
    } finally {
      await server.close()
    }
  })

  it('rejects invalid service ports and non-absolute paths', async () => {
    const server = createTestServer()
    try {
      expect(() => server.server.reportService(0)).toThrow(RangeError)
      expect(() => server.server.reportService(70000)).toThrow(RangeError)
      expect(() => server.server.reportService(3210, 'quotes')).toThrow(TypeError)
      await server.expectSilence(20)
    } finally {
      await server.close()
    }
  })
})
