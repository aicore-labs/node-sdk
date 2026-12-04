import { ErrorCodes, JsonRpcError } from './errors.js'
import { llmChat, llmModels } from './llm.js'
import type {
  Context,
  ExtensionEnv,
  ExtensionIdentity,
  HostIdentity,
  JsonRpcId,
  LLMChatRequest,
  LLMChatResult,
  LLMModels,
  ProgressInput,
} from './types.js'

export interface ContextInit {
  id: JsonRpcId
  method: string
  signal: AbortSignal
  env: ExtensionEnv
  extension(): ExtensionIdentity | null
  host(): HostIdentity | null
  progress(input: ProgressInput): void
  reportService(port: number, path?: string): void
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
}

/** Validate and normalize a `ctx.progress()` payload. `percent` defaults to 0. */
export function normalizeProgress(input: ProgressInput | undefined): Required<Pick<ProgressInput, 'percent'>> &
  Pick<ProgressInput, 'message' | 'stage'> {
  const percent = input?.percent ?? 0
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new JsonRpcError(ErrorCodes.InvalidParams, 'progress percent must be a number between 0 and 100')
  }
  if (input?.message !== undefined && typeof input.message !== 'string') {
    throw new JsonRpcError(ErrorCodes.InvalidParams, 'progress message must be a string')
  }
  if (input?.stage !== undefined && typeof input.stage !== 'string') {
    throw new JsonRpcError(ErrorCodes.InvalidParams, 'progress stage must be a string')
  }
  return { percent, message: input?.message, stage: input?.stage }
}

/** Validate a `ctx.reportService()` port/path pair against as-ext-v1 §8. */
export function validateServiceEndpoint(port: number, path?: string): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new JsonRpcError(ErrorCodes.InvalidParams, 'service port must be an integer between 1 and 65535')
  }
  if (path !== undefined && (typeof path !== 'string' || !path.startsWith('/'))) {
    throw new JsonRpcError(ErrorCodes.InvalidParams, 'service path must start with "/"')
  }
}

export function createContext(init: ContextInit): Context {
  return {
    id: init.id,
    method: init.method,
    signal: init.signal,
    env: init.env,
    get extension(): ExtensionIdentity | null {
      return init.extension()
    },
    get host(): HostIdentity | null {
      return init.host()
    },
    progress(input: ProgressInput): void {
      init.progress(normalizeProgress(input))
    },
    reportService(port: number, path?: string): void {
      validateServiceEndpoint(port, path)
      init.reportService(port, path)
    },
    request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown> {
      return init.request(method, params, timeoutMs)
    },
    llmModels(timeoutMs?: number): Promise<LLMModels> {
      return llmModels(init.request, timeoutMs)
    },
    llmChat(request: LLMChatRequest, timeoutMs?: number): Promise<LLMChatResult> {
      return llmChat(init.request, request, timeoutMs)
    },
  }
}
