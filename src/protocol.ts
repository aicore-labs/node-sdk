import { createContext, validateServiceEndpoint } from './context.js'
import { decodeFrame, isRecord, readId } from './decode.js'
import type { DecodedResponse } from './decode.js'
import { ErrorCodes, JsonRpcError, describeError, errorMessage } from './errors.js'
import { llmChat, llmModels } from './llm.js'
import type {
  Context,
  ExtensionEnv,
  ExtensionIdentity,
  Handler,
  HostIdentity,
  InitializeInfo,
  JsonRpcId,
  LLMChatRequest,
  LLMChatResult,
  LLMModels,
  ProgressInput,
} from './types.js'

/** Protocol number this SDK implements (as-ext-v1). */
export const SUPPORTED_PROTOCOL = 1

/** Default method name for the local-service announcement (methods.json). */
export const SERVICE_READY_METHOD = 'service.ready'

const SHUTDOWN_TIMEOUT_MS = 5000

export { decodeFrame } from './decode.js'
export type { DecodedFrame, DecodedInvalid, DecodedNotification, DecodedRequest, DecodedResponse } from './decode.js'

interface PendingCall {
  key: string
  id: JsonRpcId
  method: string
  controller: AbortController
  settled: boolean
}

interface PendingOutbound {
  resolve(value: unknown): void
  reject(error: unknown): void
  timer: ReturnType<typeof setTimeout>
}

export interface DispatcherOptions {
  handlers: Record<string, Handler>
  /** Write one JSON-RPC object; may throw if it cannot be serialized. */
  send(frame: unknown): void
  /** Diagnostics; must never write to the protocol stream. */
  log(line: string): void
  onInitialize?: (info: InitializeInfo) => void | Promise<void>
  onShutdown?: () => void | Promise<void>
  exit(code: number): void
  maxConcurrent: number
  env: ExtensionEnv
  shutdownTimeoutMs?: number
}

export interface Dispatcher {
  handleFrame(line: string): void
  /** Emit a notification frame from the process (events, service.ready). */
  notify(method: string, params?: unknown): void
  /** Send a request to the host (only advertised hostRequests methods). */
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
  llmModels(timeoutMs?: number): Promise<LLMModels>
  llmChat(request: LLMChatRequest, timeoutMs?: number): Promise<LLMChatResult>
  beginShutdown(): void
  /** Abort and forget every in-flight call. */
  abortAll(): void
  readonly inflight: number
  readonly shuttingDown: boolean
}

function parseInitialize(params: unknown): InitializeInfo {
  const record = isRecord(params) ? params : {}
  const extensionRecord = isRecord(record.extension) ? record.extension : null
  const hostRecord = isRecord(record.host) ? record.host : null
  const capabilitiesRecord = isRecord(record.capabilities) ? record.capabilities : null
  const protocol = typeof record.protocol === 'number' ? record.protocol : Number.NaN
  const hostRequests =
    capabilitiesRecord && Array.isArray(capabilitiesRecord.hostRequests)
      ? capabilitiesRecord.hostRequests.filter((item): item is string => typeof item === 'string' && item !== '')
      : []
  return {
    protocol,
    extension:
      extensionRecord && typeof extensionRecord.id === 'string'
        ? {
            id: extensionRecord.id,
            version: typeof extensionRecord.version === 'string' ? extensionRecord.version : '',
          }
        : null,
    host: hostRecord
      ? {
          ...(typeof hostRecord.name === 'string' ? { name: hostRecord.name } : {}),
          ...(typeof hostRecord.version === 'string' ? { version: hostRecord.version } : {}),
        }
      : null,
    capabilities: { hostRequests },
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

export function createDispatcher(options: DispatcherOptions): Dispatcher {
  const pending = new Map<string, PendingCall>()
  const outbound = new Map<string, PendingOutbound>()
  let nextOutbound = 0
  let hostRequests: string[] = []
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS
  const maxConcurrent = Math.max(1, options.maxConcurrent)
  let extension: ExtensionIdentity | null = null
  let host: HostIdentity | null = null
  let initialized = false
  let shuttingDown = false

  function trySend(frame: unknown): boolean {
    try {
      options.send(frame)
      return true
    } catch (error) {
      options.log(`agentstudio: failed to write frame: ${describeError(error)}`)
      return false
    }
  }

  function notify(method: string, params?: unknown): void {
    if (typeof method !== 'string' || method.trim() === '') {
      options.log('agentstudio: notify requires a non-empty method')
      return
    }
    trySend({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  function respondResult(id: JsonRpcId, result: unknown): void {
    trySend({ jsonrpc: '2.0', id, result: result === undefined ? null : result })
  }

  function respondError(id: JsonRpcId, code: number, message = errorMessage(code), data?: unknown): void {
    const error = { code, message, ...(data === undefined ? {} : { data }) }
    trySend({ jsonrpc: '2.0', id, error })
  }

  function settleOutbound(frame: DecodedResponse): void {
    const key = frame.id === null || frame.id === undefined ? '' : String(frame.id)
    const call = outbound.get(key)
    if (!call) {
      options.log(`agentstudio: dropping unsolicited response for id ${key}`)
      return
    }
    outbound.delete(key)
    clearTimeout(call.timer)
    if (frame.error) {
      call.reject(
        new JsonRpcError(
          frame.error.code ?? ErrorCodes.InternalError,
          frame.error.message,
          frame.error.data,
        ),
      )
      return
    }
    call.resolve(frame.result)
  }

  function request(method: string, params?: unknown, timeoutMs = 120000): Promise<unknown> {
    if (typeof method !== 'string' || method.trim() === '') {
      return Promise.reject(new JsonRpcError(ErrorCodes.InvalidRequest, 'host request method is required'))
    }
    if (!hostRequests.includes(method)) {
      return Promise.reject(
        new JsonRpcError(ErrorCodes.MethodNotFound, 'host request is not supported by the host'),
      )
    }
    if (shuttingDown) {
      return Promise.reject(new JsonRpcError(ErrorCodes.ProcessUnavailable))
    }
    const id = `sdk-${++nextOutbound}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!outbound.has(id)) return
        outbound.delete(id)
        trySend({ jsonrpc: '2.0', method: '$/cancel', params: { id } })
        reject(new JsonRpcError(ErrorCodes.Timeout))
      }, timeoutMs)
      outbound.set(id, { resolve, reject, timer })
      if (!trySend({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })) {
        clearTimeout(timer)
        outbound.delete(id)
        reject(new JsonRpcError(ErrorCodes.ProcessUnavailable))
      }
    })
  }

  function settleResult(call: PendingCall, result: unknown): void {
    if (call.settled) return
    call.settled = true
    pending.delete(call.key)
    if (!trySend({ jsonrpc: '2.0', id: call.id, result: result === undefined ? null : result })) {
      respondError(call.id, ErrorCodes.InternalError)
    }
  }

  function settleError(call: PendingCall, error: unknown): void {
    if (call.settled) return
    call.settled = true
    pending.delete(call.key)
    if (error instanceof JsonRpcError) {
      respondError(call.id, error.code, error.message, error.data)
      return
    }
    options.log(`agentstudio: handler ${call.method} (id ${call.key}) failed: ${describeError(error)}`)
    respondError(call.id, ErrorCodes.InternalError)
  }

  function buildProgressParams(id: JsonRpcId, input: ProgressInput): Record<string, unknown> {
    return {
      id: String(id),
      percent: input.percent,
      ...(input.message === undefined ? {} : { message: input.message }),
      ...(input.stage === undefined ? {} : { stage: input.stage }),
    }
  }

  function runHandler(call: PendingCall, handler: Handler, method: string, params: unknown): void {
    const ctx: Context = createContext({
      id: call.id,
      method,
      signal: call.controller.signal,
      env: options.env,
      extension: () => extension,
      host: () => host,
      progress: (input: ProgressInput) => {
        if (call.settled) return
        trySend({ jsonrpc: '2.0', method: '$/progress', params: buildProgressParams(call.id, input) })
      },
      reportService: (port: number, path?: string) => {
        validateServiceEndpoint(port, path)
        trySend({
          jsonrpc: '2.0',
          method: SERVICE_READY_METHOD,
          params: { port, ...(path === undefined ? {} : { path }) },
        })
      },
      request,
    })

    const execute = (): void => {
      try {
        const result = handler(ctx, params)
        if (isPromiseLike(result)) {
          result.then(
            (value: unknown) => {
              settleResult(call, value)
            },
            (error: unknown) => {
              settleError(call, error)
            },
          )
        } else {
          settleResult(call, result)
        }
      } catch (error) {
        settleError(call, error)
      }
    }
    execute()
  }

  function handleCancel(params: unknown): void {
    const record = isRecord(params) ? params : {}
    const rawId = readId(record.id)
    if (rawId === undefined || rawId === null) return
    const call = pending.get(String(rawId))
    if (!call) return
    call.settled = true
    pending.delete(call.key)
    respondError(call.id, ErrorCodes.Cancelled)
    call.controller.abort()
  }

  function handleInitialize(params: unknown): boolean {
    const info = parseInitialize(params)
    if (info.protocol !== SUPPORTED_PROTOCOL) {
      options.log(
        `agentstudio: unsupported as-ext protocol ${String(info.protocol)}; this process SDK speaks protocol ${SUPPORTED_PROTOCOL}`,
      )
      runExit(1)
      return false
    }
    extension = info.extension
    host = info.host
    hostRequests = info.capabilities.hostRequests ?? []
    if (!initialized) {
      initialized = true
      if (options.onInitialize) {
        try {
          void Promise.resolve(options.onInitialize(info)).catch((error: unknown) => {
            options.log(`agentstudio: onInitialize failed: ${describeError(error)}`)
          })
        } catch (error) {
          options.log(`agentstudio: onInitialize failed: ${describeError(error)}`)
        }
      }
    }
    return true
  }

  function handleNotification(method: string, params: unknown): void {
    switch (method) {
      case 'initialize':
        handleInitialize(params)
        return
      case '$/cancel':
        handleCancel(params)
        return
      case '$/shutdown':
        beginShutdown()
        return
      default:
        return
    }
  }

  function handleRequest(id: JsonRpcId, method: string, params: unknown): void {
    if (method === 'initialize') {
      if (handleInitialize(params)) respondResult(id, null)
      return
    }
    if (method === '$/cancel') {
      handleCancel(params)
      respondResult(id, null)
      return
    }
    if (method === '$/shutdown') {
      respondResult(id, null)
      beginShutdown()
      return
    }
    if (method.startsWith('$/')) {
      respondError(id, ErrorCodes.MethodNotFound)
      return
    }
    if (shuttingDown) {
      respondError(id, ErrorCodes.ProcessUnavailable)
      return
    }
    const handler = options.handlers[method]
    if (!handler) {
      respondError(id, ErrorCodes.MethodNotFound)
      return
    }
    const key = String(id)
    if (pending.has(key)) {
      respondError(id, ErrorCodes.InvalidRequest, 'duplicate request id')
      return
    }
    if (pending.size >= maxConcurrent) {
      respondError(id, ErrorCodes.ResourceLimit)
      return
    }
    const call: PendingCall = { key, id, method, controller: new AbortController(), settled: false }
    pending.set(key, call)
    runHandler(call, handler, method, params)
  }

  function handleFrame(line: string): void {
    const frame = decodeFrame(line)
    switch (frame.kind) {
      case 'response':
        settleOutbound(frame)
        return
      case 'notification':
        handleNotification(frame.method, frame.params)
        return
      case 'request':
        handleRequest(frame.id, frame.method, frame.params)
        return
      case 'invalid':
        if (frame.id !== undefined) {
          respondError(frame.id, frame.code)
        } else {
          options.log(`agentstudio: dropped frame: ${frame.reason}`)
        }
    }
  }

  function abortAll(): void {
    for (const call of pending.values()) {
      call.settled = true
      call.controller.abort()
    }
    pending.clear()
    for (const call of outbound.values()) {
      clearTimeout(call.timer)
      call.reject(new JsonRpcError(ErrorCodes.ProcessUnavailable))
    }
    outbound.clear()
  }

  function runExit(code: number): void {
    try {
      options.exit(code)
    } catch (error) {
      options.log(`agentstudio: exit handler failed: ${describeError(error)}`)
    }
  }

  async function finishShutdown(): Promise<void> {
    const deadline = Date.now() + shutdownTimeoutMs
    while (pending.size > 0 && Date.now() < deadline) {
      await sleep(10)
    }
    abortAll()
    if (options.onShutdown) {
      try {
        await options.onShutdown()
      } catch (error) {
        options.log(`agentstudio: onShutdown failed: ${describeError(error)}`)
      }
    }
    runExit(0)
  }

  function beginShutdown(): void {
    if (shuttingDown) return
    shuttingDown = true
    void finishShutdown()
  }

  return {
    handleFrame,
    notify,
    request,
    llmModels: (timeoutMs?: number) => llmModels(request, timeoutMs),
    llmChat: (input: LLMChatRequest, timeoutMs?: number) => llmChat(request, input, timeoutMs),
    beginShutdown,
    abortAll,
    get inflight(): number {
      return pending.size
    },
    get shuttingDown(): boolean {
      return shuttingDown
    },
  }
}
