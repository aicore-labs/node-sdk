import { describe, expect, it } from 'vitest'

import { ErrorCodes, JsonRpcError } from '../errors.js'
import { createTestServer, initializeFrame } from './harness.js'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function initialized(requests: string[]) {
  const server = createTestServer()
  server.send(initializeFrame(1, '0.0.1', requests))
  await sleep(0)
  return server
}

describe('host requests', () => {
  it('rejects a method the host did not advertise', async () => {
    const server = createTestServer()
    await expect(server.server.request('host/llm.models', {})).rejects.toMatchObject({
      code: ErrorCodes.MethodNotFound,
    })
    await server.close()
  })

  it('matches the response by id and resolves the result', async () => {
    const server = await initialized(['host/llm.models'])
    const pending = server.server.request('host/llm.models', {})
    const frame = (await server.nextFrame()) as { id: string; method: string }
    expect(frame.method).toBe('host/llm.models')
    server.send({ jsonrpc: '2.0', id: frame.id, result: { granted: true } })
    await expect(pending).resolves.toEqual({ granted: true })
    await server.close()
  })

  it('rejects with the host error code and data', async () => {
    const server = await initialized(['host/llm.chat'])
    const pending = server.server.request('host/llm.chat', {})
    const frame = (await server.nextFrame()) as { id: string }
    server.send({
      jsonrpc: '2.0',
      id: frame.id,
      error: { code: -32010, message: 'not granted', data: { reason: 'llm_not_granted' } },
    })
    const failure = await pending.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(JsonRpcError)
    expect(failure).toMatchObject({ code: -32010, data: { reason: 'llm_not_granted' } })
    await server.close()
  })

  it('times out and sends $/cancel', async () => {
    const server = await initialized(['host/llm.chat'])
    const pending = server.server.request('host/llm.chat', {}, 10)
    const request = (await server.nextFrame()) as { id: string }
    await expect(pending).rejects.toMatchObject({ code: ErrorCodes.Timeout })
    const cancel = (await server.nextFrame()) as { method: string; params: { id: string } }
    expect(cancel.method).toBe('$/cancel')
    expect(cancel.params.id).toBe(request.id)
    await server.close()
  })

  it('parses llm.models and llm.chat helpers', async () => {
    const server = await initialized(['host/llm.models', 'host/llm.chat'])
    const modelsPending = server.server.llmModels()
    const modelsFrame = (await server.nextFrame()) as { id: string }
    server.send({
      jsonrpc: '2.0',
      id: modelsFrame.id,
      result: {
        granted: true,
        default: 'mdl-a',
        models: [
          { id: 'mdl-a', name: 'A', provider: 'deepseek', model: 'deepseek-chat', tags: [], health: 'ready' },
        ],
        limits: { maxMessages: 64, maxInputBytes: 1024, maxOutputTokens: 4096, timeoutMs: 120000 },
      },
    })
    await expect(modelsPending).resolves.toMatchObject({ granted: true, default: 'mdl-a' })

    const chatPending = server.server.llmChat({ messages: [{ role: 'user', content: 'hi' }] })
    const chatFrame = (await server.nextFrame()) as { id: string }
    server.send({
      jsonrpc: '2.0',
      id: chatFrame.id,
      result: {
        model: 'mdl-a',
        message: { role: 'assistant', content: 'ok' },
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
      },
    })
    await expect(chatPending).resolves.toMatchObject({
      message: { content: 'ok' },
      usage: { totalTokens: 3 },
    })
    await server.close()
  })
})
