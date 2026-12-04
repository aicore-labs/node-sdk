import { ErrorCodes, JsonRpcError } from './errors.js'
import type {
  LLMChatRequest,
  LLMChatResult,
  LLMLimits,
  LLMModel,
  LLMModels,
  LLMMessage,
  LLMUsage,
} from './types.js'

export const LLM_MODELS_METHOD = 'host/llm.models'
export const LLM_CHAT_METHOD = 'host/llm.chat'

export type HostRequest = (method: string, params?: unknown, timeoutMs?: number) => Promise<unknown>

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export async function llmModels(request: HostRequest, timeoutMs = 30000): Promise<LLMModels> {
  const payload = record(await request(LLM_MODELS_METHOD, {}, timeoutMs))
  if (!payload) {
    throw new JsonRpcError(ErrorCodes.InternalError, 'host/llm.models returned a non-object')
  }
  const rawModels = Array.isArray(payload.models) ? payload.models : []
  const models: LLMModel[] = []
  for (const item of rawModels) {
    const entry = record(item)
    if (!entry) continue
    models.push({
      id: text(entry.id),
      name: text(entry.name),
      provider: text(entry.provider),
      model: text(entry.model),
      ...(typeof entry.contextWindow === 'number' ? { contextWindow: entry.contextWindow } : {}),
      tags: Array.isArray(entry.tags) ? entry.tags.filter((tag): tag is string => typeof tag === 'string') : [],
      health: text(entry.health),
    })
  }
  const rawLimits = record(payload.limits)
  const limits: LLMLimits = {
    maxMessages: num(rawLimits?.maxMessages),
    maxInputBytes: num(rawLimits?.maxInputBytes),
    maxOutputTokens: num(rawLimits?.maxOutputTokens),
    timeoutMs: num(rawLimits?.timeoutMs),
  }
  return {
    granted: payload.granted === true,
    ...(typeof payload.default === 'string' && payload.default !== '' ? { default: payload.default } : {}),
    models,
    limits,
  }
}

export async function llmChat(
  request: HostRequest,
  payload: LLMChatRequest,
  timeoutMs = 120000,
): Promise<LLMChatResult> {
  const raw = record(await request(LLM_CHAT_METHOD, payload, timeoutMs))
  if (!raw) {
    throw new JsonRpcError(ErrorCodes.InternalError, 'host/llm.chat returned a non-object')
  }
  const rawMessage = record(raw.message) ?? {}
  const message: LLMMessage = {
    role: text(rawMessage.role) || 'assistant',
    content: text(rawMessage.content),
  }
  const rawUsage = record(raw.usage)
  const usage: LLMUsage | undefined = rawUsage
    ? {
        promptTokens: num(rawUsage.promptTokens),
        completionTokens: num(rawUsage.completionTokens),
        totalTokens: num(rawUsage.totalTokens),
      }
    : undefined
  return {
    model: text(raw.model),
    message,
    ...(text(raw.finishReason) ? { finishReason: text(raw.finishReason) } : {}),
    ...(usage ? { usage } : {}),
  }
}
